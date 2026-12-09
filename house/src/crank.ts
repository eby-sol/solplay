// House service: settles instant bets and runs Crash + Colour rounds.
// Run with: npm start
import type { SolplayProgram } from "./common";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { HashChain } from "./chains";
import { assertNotMainnet, loadKeypair, log, makeProgram, pdas, sleep } from "./common";
import { crashPointX100, crashSlotsToReach, GAME, roundHash, STREAM } from "./fairness";
import { big, bn, ensureChain, errLogs, errName, isErr, priority, sendBatched, settleRoundBetIx } from "./onchain";

const ROUND_OPEN = 0;
const ROUND_RUNNING = 1;
const ROUND_REVEALED = 2;
const ROUND_BET_ROUND_OFFSET = 8 + 32; // discriminator + player

class House {
  chains = new Map<number, HashChain>();
  constructor(public program: SolplayProgram, public operator: Keypair) {}

  async chain(stream: number): Promise<HashChain> {
    const c = await ensureChain(this.program, this.operator, stream);
    this.chains.set(stream, c);
    return c;
  }

  // ------------------------------------------------------------ instant games
  async instantLoop() {
    const chainPk = pdas.chain(STREAM.INSTANT);
    for (;;) {
      try {
        const acc: any = await this.program.account.seedChain.fetch(chainPk);
        let idx = big(acc.revealedIndex);
        const next = big(acc.nextIndex);
        if (idx < next) {
          const chain = await this.chain(STREAM.INSTANT);
          const bets = await this.program.account.instantBet.all();
          const byIdx = new Map(bets.map((b: any) => [big(b.account.seedIndex).toString(), b]));
          const ixs = [];
          while (idx < next && byIdx.has(idx.toString()) && ixs.length < 8) {
            const b: any = byIdx.get(idx.toString());
            ixs.push(
              await this.program.methods
                .settleInstantBet(Array.from(chain.seedFor(idx)))
                .accountsStrict({
                  cranker: this.operator.publicKey,
                  bet: b.publicKey,
                  player: b.account.player,
                  playerState: pdas.player(b.account.player),
                  house: pdas.house(),
                  chain: chainPk,
                  vault: pdas.vault(),
                  systemProgram: SystemProgram.programId,
                })
                .instruction(),
            );
            idx++;
          }
          if (ixs.length) {
            // One bet per transaction: seeds must be revealed in order anyway.
            await sendBatched(this.program, ixs, 1);
            log("instant", `settled ${ixs.length} bet(s), next seed #${idx}`);
            continue;
          }
        } else {
          await this.chain(STREAM.INSTANT); // rotates the chain when it runs out
        }
      } catch (e) {
        log("instant", "error:", errName(e).slice(0, 300), errLogs(e));
        await sleep(isErr(e, "429") ? 10_000 : 2000);
      }
      await sleep(1500);
    }
  }

  // ------------------------------------------------------------ rounds
  async roundLoop(game: number) {
    const stream = game === GAME.CRASH ? STREAM.CRASH : STREAM.COLOUR;
    const name = game === GAME.CRASH ? "crash" : "colour";
    for (;;) {
      try {
        const house: any = await this.program.account.house.fetch(pdas.house());
        if (house.paused) {
          await sleep(5000);
          continue;
        }
        const lastId = big(game === GAME.CRASH ? house.crashRoundId : house.colourRoundId);
        let roundPk = pdas.round(game, lastId);
        let round: any = lastId > 0n ? await this.program.account.round.fetchNullable(roundPk) : null;

        if (!round || round.status === ROUND_REVEALED) {
          if (round) await this.finishRound(roundPk, round, name); // leftovers from a restart
          const chain = await this.chain(stream);
          void chain;
          const id = lastId + 1n;
          roundPk = pdas.round(game, id);
          await this.program.methods
            .openRound(game, bn(id))
            .accountsStrict({
              operator: this.operator.publicKey,
              house: pdas.house(),
              chain: pdas.chain(stream),
              round: roundPk,
              systemProgram: SystemProgram.programId,
            })
            .preInstructions(priority())
            .rpc();
          round = await this.program.account.round.fetch(roundPk);
          log(name, `round #${id} open, betting until ${new Date(Number(round.lockTs) * 1000).toISOString().slice(11, 19)}`);
        }

        await this.waitUntil(Number(round.lockTs));

        if (game === GAME.CRASH && round.status === ROUND_OPEN) {
          await this.retryTooEarly(() =>
            this.program.methods
              .startCrash()
              .accountsStrict({ operator: this.operator.publicKey, house: pdas.house(), round: roundPk })
              .preInstructions(priority())
              .rpc(),
          );
          round = await this.program.account.round.fetch(roundPk);
        }

        const chain = this.chains.get(stream) ?? (await this.chain(stream));
        const seed = chain.seedFor(big(round.seedIndex));

        if (game === GAME.CRASH && round.status === ROUND_RUNNING) {
          const crash = crashPointX100(roundHash(seed, roundPk.toBytes()), round.edgeBps);
          const target = Number(round.startSlot) + crashSlotsToReach(crash);
          // Sleep most of the way (slots are ~400ms), then check a few times near the end.
          for (;;) {
            const slot = await this.program.provider.connection.getSlot("processed");
            if (slot >= target) break;
            await sleep(Math.max(400, (target - slot) * 400 - 800));
          }
          log(name, `round #${round.id} crashed at ${(Number(crash) / 100).toFixed(2)}x`);
        }

        await this.retryTooEarly(() =>
          this.program.methods
            .revealRound(Array.from(seed))
            .accountsStrict({ cranker: this.operator.publicKey, round: roundPk, chain: pdas.chain(stream) })
            .preInstructions(priority())
            .rpc(),
        );
        round = await this.program.account.round.fetch(roundPk);
        if (game === GAME.COLOUR) log(name, `round #${round.id} result: ${round.result}`);
        await this.finishRound(roundPk, round, name);
        await sleep(game === GAME.CRASH ? 3000 : 2000);
      } catch (e) {
        log(name, "error:", errName(e).slice(0, 300), errLogs(e));
        await sleep(3000);
      }
    }
  }

  /** Settle every bet of a revealed round, then close it to recover rent. */
  async finishRound(roundPk: PublicKey, round: any, name: string) {
    for (let attempt = 0; attempt < 10; attempt++) {
      const bets = await this.program.account.roundBet.all([
        { memcmp: { offset: ROUND_BET_ROUND_OFFSET, bytes: roundPk.toBase58() } },
      ]);
      if (bets.length) {
        const ixs = await Promise.all(
          bets.map((b: any) => settleRoundBetIx(this.program, this.operator.publicKey, b.publicKey, b.account)),
        );
        await sendBatched(this.program, ixs, 2);
        log(name, `settled ${bets.length} bet(s) for round #${round.id}`);
      }
      const fresh: any = await this.program.account.round.fetch(roundPk);
      if (fresh.settled >= fresh.bets) break;
      await sleep(1000); // RPC may not show every bet account yet
    }
    try {
      await this.program.methods
        .closeRound()
        .accountsStrict({ operator: this.operator.publicKey, house: pdas.house(), round: roundPk })
        .preInstructions(priority())
        .rpc();
    } catch (e) {
      log(name, `could not close round #${round.id}:`, errName(e).slice(0, 120));
    }
  }

  async waitUntil(unixTs: number) {
    const conn = this.program.provider.connection;
    for (;;) {
      const slot = await conn.getSlot("confirmed");
      const chainTime = (await conn.getBlockTime(slot)) ?? Math.floor(Date.now() / 1000);
      if (chainTime >= unixTs) return;
      await sleep(Math.min(3000, Math.max(500, (unixTs - chainTime) * 1000)));
    }
  }

  async retryTooEarly(fn: () => Promise<unknown>) {
    for (let i = 0; ; i++) {
      try {
        return await fn();
      } catch (e) {
        if (isErr(e, "TooEarly") && i < 60) {
          await sleep(800);
          continue;
        }
        throw e;
      }
    }
  }
}

// A stray RPC error (e.g. HTTP 429) must not take the whole service down.
process.on("unhandledRejection", (e) => log("house", "unhandled:", errName(e).slice(0, 200)));

async function main() {
  const operator = loadKeypair(process.env.OPERATOR_KEYPAIR ?? "./operator.json");
  const { connection, program } = makeProgram(operator);
  await assertNotMainnet(connection);
  log("house", `operator ${operator.publicKey.toBase58()} | program ${program.programId.toBase58()}`);
  const house = new House(program, operator);
  for (const s of [STREAM.INSTANT, STREAM.CRASH, STREAM.COLOUR]) {
    for (let attempt = 1; ; attempt++) {
      try {
        await house.chain(s);
        break;
      } catch (e) {
        if (attempt >= 10) throw e;
        log("house", `startup: stream ${s} not ready (${errName(e).slice(0, 80)}), retrying`);
        await sleep(3000 * attempt);
      }
    }
  }
  await Promise.all([house.instantLoop(), house.roundLoop(GAME.CRASH), house.roundLoop(GAME.COLOUR)]);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
