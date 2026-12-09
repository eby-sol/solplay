// Simulates settling the next unsettled instant bet and prints the full program logs.
//   npm run debug-settle            (simulate only)
//   npm run debug-settle -- --send  (also send it if the simulation passes)
import { ComputeBudgetProgram, SystemProgram, Transaction } from "@solana/web3.js";
import { HashChain } from "./chains";
import { loadKeypair, makeProgram, pdas } from "./common";
import { big } from "./onchain";

async function main() {
  const operator = loadKeypair(process.env.OPERATOR_KEYPAIR ?? "./operator.json");
  const { connection, program } = makeProgram(operator);
  const chainPk = pdas.chain(0);
  const chain = await program.account.seedChain.fetch(chainPk);
  const idx = big(chain.revealedIndex);
  console.log(`chain #${chain.chainId}: next seed to reveal #${idx}, handed out up to #${big(chain.nextIndex) - 1n}`);
  const secret = HashChain.load(0, chain.chainId);
  if (!secret) throw new Error("secret chain file missing");

  const bets = await program.account.instantBet.all();
  const bet = bets.find((b) => big(b.account.seedIndex) === idx);
  if (!bet) {
    console.log("No bet account found for that seed index. Open bets:", bets.map((b) => big(b.account.seedIndex).toString()));
    return;
  }
  console.log("bet", bet.publicKey.toBase58(), "game", bet.account.game, "player", bet.account.player.toBase58());
  const seed = secret.seedFor(idx);
  const ix = await program.methods
    .settleInstantBet(Array.from(seed))
    .accountsStrict({
      cranker: operator.publicKey,
      bet: bet.publicKey,
      player: bet.account.player,
      playerState: pdas.player(bet.account.player),
      house: pdas.house(),
      chain: chainPk,
      vault: pdas.vault(),
      systemProgram: SystemProgram.programId,
    })
    .instruction();
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ix);
  tx.feePayer = operator.publicKey;
  tx.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
  tx.sign(operator);
  const sim = await connection.simulateTransaction(tx);
  console.log("\n--- simulation ---");
  console.log("error:", JSON.stringify(sim.value.err));
  console.log("compute units:", sim.value.unitsConsumed);
  for (const l of sim.value.logs ?? []) console.log(l);

  if (!sim.value.err && process.argv.includes("--send")) {
    const sig = await connection.sendRawTransaction(tx.serialize());
    await connection.confirmTransaction(sig, "confirmed");
    console.log("\nsent:", sig);
  }
}

main().catch((e) => {
  console.error("debug-settle failed:", e?.message ?? e);
  if (e?.logs) for (const l of e.logs) console.error(l);
  process.exit(1);
});
