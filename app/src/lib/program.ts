"use client";
import { useMemo } from "react";
import { Buffer } from "buffer";
import { AnchorProvider, BN, EventParser, Program } from "@coral-xyz/anchor";
import { useAnchorWallet, useConnection, useWallet } from "@solana/wallet-adapter-react";
import {
  ComputeBudgetProgram,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import idl from "@/idl/solplay.json";
import type { Solplay } from "@/idl/solplay";

export type SolplayProgram = Program<Solplay>;
export const PROGRAM_ID = new PublicKey(idl.address);
export const RPC_URL = process.env.NEXT_PUBLIC_RPC_URL ?? "https://api.devnet.solana.com";

const u8 = (n: number) => Buffer.from([n]);
export const u64le = (n: bigint | number) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};
const pda = (...seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, PROGRAM_ID)[0];

export const pdas = {
  house: () => pda(Buffer.from("house")),
  vault: () => pda(Buffer.from("vault")),
  chain: (stream: number) => pda(Buffer.from("chain"), u8(stream)),
  player: (owner: PublicKey) => pda(Buffer.from("player"), owner.toBuffer()),
  bet: (owner: PublicKey, nonce: bigint | number) => pda(Buffer.from("bet"), owner.toBuffer(), u64le(nonce)),
  round: (game: number, id: bigint | number) => pda(Buffer.from("round"), u8(game), u64le(id)),
  roundBet: (owner: PublicKey, nonce: bigint | number) =>
    pda(Buffer.from("rbet"), owner.toBuffer(), u64le(nonce)),
};

export const bn = (v: bigint | number) => new BN(v.toString());
export const big = (v: BN | number | bigint) => BigInt(v.toString());
export const sol = (lamports: bigint | number | BN) => Number(big(lamports as BN)) / LAMPORTS_PER_SOL;
export const toLamports = (s: number) => BigInt(Math.round(s * LAMPORTS_PER_SOL));
export const fmtSol = (lamports: bigint | number | BN, digits = 4) =>
  sol(lamports).toLocaleString(undefined, { maximumFractionDigits: digits });
export const fmtMult = (x100: bigint | number) => (Number(x100) / 100).toFixed(2) + "×";
export const short = (pk: PublicKey | string) => {
  const s = pk.toString();
  return s.slice(0, 4) + "…" + s.slice(-4);
};

/** Read-only program for visitors without a wallet. */
const dummyWallet = (() => {
  const kp = Keypair.generate();
  return {
    publicKey: kp.publicKey,
    signTransaction: async <T,>(t: T) => t,
    signAllTransactions: async <T,>(t: T[]) => t,
  };
})();

export function useProgram(): SolplayProgram {
  const { connection } = useConnection();
  const wallet = useAnchorWallet();
  return useMemo(() => {
    const provider = new AnchorProvider(connection, (wallet ?? dummyWallet) as never, { commitment: "confirmed" });
    return new Program<Solplay>(idl as Solplay, provider);
  }, [connection, wallet]);
}

/** Fetch program events from the transactions that touched `address`. */
export async function eventsFor(program: SolplayProgram, address: PublicKey, limit = 5) {
  const connection = program.provider.connection;
  const eventParser = new EventParser(program.programId, program.coder);
  const sigs = await connection.getSignaturesForAddress(address, { limit }, "confirmed");
  const out: { name: string; data: any }[] = [];
  for (const s of sigs) {
    const tx = await connection.getTransaction(s.signature, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    });
    const logs = tx?.meta?.logMessages;
    if (!logs) continue;
    for (const ev of eventParser.parseLogs(logs)) out.push(ev);
  }
  return out;
}

/** Small priority fee so devnet validators don't drop our transactions. */
export const PRIORITY_MICRO_LAMPORTS = Number(process.env.NEXT_PUBLIC_PRIORITY_FEE ?? 50_000);

/**
 * Hook that sends instructions with the connected wallet.
 * The wallet only signs; we broadcast through our own RPC and rebroadcast
 * until the transaction lands, because wallet RPCs often drop devnet txs.
 */
export function useSender() {
  const { connection } = useConnection();
  const { publicKey, sendTransaction, signTransaction } = useWallet();
  return async (ixs: TransactionInstruction[]) => {
    if (!publicKey) throw new Error("Connect a wallet first");
    const tx = new Transaction().add(
      ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_MICRO_LAMPORTS }),
      ...ixs,
    );
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
    tx.recentBlockhash = blockhash;
    tx.feePayer = publicKey;

    if (!signTransaction) {
      const sig = await sendTransaction(tx, connection);
      const res = await connection.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
      if (res.value.err) throw new Error("Transaction failed: " + JSON.stringify(res.value.err));
      return sig;
    }

    const signed = await signTransaction(tx);
    const raw = signed.serialize();
    const sig = await connection.sendRawTransaction(raw, { skipPreflight: false, maxRetries: 0 });
    let lastSend = Date.now();
    for (;;) {
      const st = (await connection.getSignatureStatuses([sig])).value[0];
      if (st?.err) throw new Error("Transaction failed: " + JSON.stringify(st.err));
      if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return sig;
      if ((await connection.getBlockHeight("confirmed")) > lastValidBlockHeight) {
        throw new Error("block height exceeded");
      }
      if (Date.now() - lastSend > 2000) {
        connection.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => {});
        lastSend = Date.now();
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  };
}

/** Returns [ixs to create the player account if needed, current nonce]. */
export async function playerPrelude(program: SolplayProgram, owner: PublicKey) {
  const ps = await program.account.playerState.fetchNullable(pdas.player(owner));
  if (ps) return { ixs: [] as TransactionInstruction[], nonce: big(ps.nonce), state: ps };
  const ix = await program.methods
    .initPlayer()
    .accountsStrict({ player: owner, playerState: pdas.player(owner), systemProgram: SystemProgram.programId })
    .instruction();
  return { ixs: [ix], nonce: 0n, state: null };
}

const PROGRAM_ERRORS: Record<number, string> = Object.fromEntries(
  (idl.errors ?? []).map((er: { code: number; name: string }) => [er.code, er.name]),
);

export function friendlyError(e: unknown): string {
  let msg = String((e as Error)?.message ?? e);
  // {"InstructionError":[3,{"Custom":6016}]} -> program error name, e.g. BettingClosed
  const custom = msg.match(/"Custom":\s*(\d+)/) ?? msg.match(/custom program error: 0x([0-9a-f]+)/i);
  if (custom) {
    const code = custom[0].includes("0x") ? parseInt(custom[1], 16) : Number(custom[1]);
    if (PROGRAM_ERRORS[code]) msg = PROGRAM_ERRORS[code];
  }
  const known: [RegExp, string][] = [
    [/User rejected/i, "You cancelled the transaction."],
    [/block height exceeded|has expired/i, "The network didn't confirm the transaction in time, so it was dropped and no SOL was taken. Please try again."],
    [/429|rate limit/i, "The devnet RPC is rate-limiting requests. Wait a few seconds and try again, or set a dedicated RPC (NEXT_PUBLIC_RPC_URL)."],
    [/BettingClosed/, "Betting closed before your bet landed, so nothing was taken. Bet earlier in the next round's countdown."],
    [/BadRoundState/, "This round has already moved on. Wait for the next one."],
    [/NotPending/, "This bet was already settled or cashed out."],
    [/TooEarly/, "Too early for that. Wait a moment and try again."],
    [/BadParams/, "Those bet settings aren't allowed. Check the target or selection."],
    [/Paused/, "The house is paused right now."],
    [/PayoutTooLarge/, "That bet could win more than the house can cover. Lower the amount or the target."],
    [/InsufficientLiquidity/, "The house vault is low right now. Try a smaller bet."],
    [/BadAmount/, "Bet amount is outside the allowed range."],
    [/SelfExcluded/, "You've paused your account. Bets open again when the pause ends."],
    [/ChainExhausted/, "The house is rotating its fairness seeds. Try again in a few seconds."],
    [/insufficient (funds|lamports)|0x1\b/i, "Not enough devnet SOL. Get some free from faucet.solana.com."],
  ];
  for (const [re, text] of known) if (re.test(msg)) return text;
  return msg.length > 160 ? msg.slice(0, 160) + "…" : msg;
}

export function randomSeed(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(32));
}

export const hex = (b: Uint8Array | number[]) => Buffer.from(b as Uint8Array).toString("hex");
