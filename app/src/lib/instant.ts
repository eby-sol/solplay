"use client";
import { useCallback, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import { instantHash, instantOutcome } from "./fairness";
import {
  big,
  bn,
  eventsFor,
  friendlyError,
  pdas,
  playerPrelude,
  randomSeed,
  useProgram,
  useSender,
} from "./program";
import { STREAM } from "./fairness";

export interface InstantResult {
  bet: PublicKey;
  game: number;
  amount: bigint;
  payout: bigint;
  outcome: bigint;
  paramA: number;
  paramB: number;
  serverSeed: Uint8Array;
  clientSeed: Uint8Array;
  seedIndex: bigint;
  /** Outcome recomputed in the browser matches what the program paid. */
  verified: boolean;
  rawHash: Uint8Array;
}

type Phase = "idle" | "signing" | "waiting" | "done" | "error";

/** Place an instant bet and wait for the house to reveal and settle it. */
export function useInstantBet(game: number) {
  const program = useProgram();
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const send = useSender();
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<InstantResult[]>([]);

  const play = useCallback(
    async (paramA: number, paramB: number, amount: bigint): Promise<InstantResult | null> => {
      setError(null);
      try {
        if (!publicKey) throw new Error("Connect a wallet first");
        setPhase("signing");
        const { ixs, nonce } = await playerPrelude(program, publicKey);
        const betPk = pdas.bet(publicKey, nonce);
        const clientSeed = randomSeed();
        const house = await program.account.house.fetch(pdas.house());
        ixs.push(
          await program.methods
            .placeInstantBet(game, paramA, paramB, bn(amount), Array.from(clientSeed))
            .accountsStrict({
              player: publicKey,
              playerState: pdas.player(publicKey),
              bet: betPk,
              house: pdas.house(),
              chain: pdas.chain(STREAM.INSTANT),
              vault: pdas.vault(),
              systemProgram: SystemProgram.programId,
            })
            .instruction(),
        );
        await send(ixs);
        setPhase("waiting");

        // The bet account closes when the house settles it.
        const started = Date.now();
        while (await connection.getAccountInfo(betPk, "confirmed")) {
          if (Date.now() - started > 90_000) {
            throw new Error("The house hasn't revealed yet. If it stays stuck, refund it from your profile after ~10 minutes.");
          }
          await new Promise((r) => setTimeout(r, 600));
        }
        let ev: any = null;
        for (let i = 0; i < 10 && !ev; i++) {
          const events = await eventsFor(program, betPk, 4);
          ev = events.find((e) => e.name === "instantBetSettled" || e.name === "InstantBetSettled")?.data;
          if (!ev) await new Promise((r) => setTimeout(r, 700));
        }
        if (!ev) throw new Error("Bet settled, but the result couldn't be loaded. Check your history in a moment.");

        const serverSeed = Uint8Array.from(ev.serverSeed);
        const h = instantHash(serverSeed, clientSeed, betPk.toBytes());
        const local = instantOutcome(game, paramA, paramB, amount, house.edgeBps, h);
        const result: InstantResult = {
          bet: betPk,
          game,
          amount,
          payout: big(ev.payout),
          outcome: big(ev.outcome),
          paramA,
          paramB,
          serverSeed,
          clientSeed,
          seedIndex: big(ev.seedIndex),
          verified: local.payout === big(ev.payout) && local.outcome === big(ev.outcome),
          rawHash: h,
        };
        setHistory((h) => [result, ...h].slice(0, 30));
        setPhase("done");
        return result;
      } catch (e) {
        setError(friendlyError(e));
        setPhase("error");
        return null;
      }
    },
    [program, connection, publicKey, send, game],
  );

  return { play, phase, error, history, busy: phase === "signing" || phase === "waiting" };
}
