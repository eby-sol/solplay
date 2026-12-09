import { BN } from "@coral-xyz/anchor";
import type { SolplayProgram } from "./common";
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { HashChain } from "./chains";
import { CHAIN_LEN, log, pdas } from "./common";

export const bn = (v: bigint | number) => new BN(v.toString());

/** Priority fee (micro-lamports per CU) so devnet doesn't drop house transactions. */
const PRIORITY = Number(process.env.PRIORITY_FEE ?? 50_000);
export const priority = () => [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY })];
export const big = (v: BN | number) => BigInt(v.toString());

export function errName(e: unknown): string {
  const any = e as { error?: { errorCode?: { code?: string } }; message?: string; logs?: string[] };
  return any?.error?.errorCode?.code ?? String(any?.message ?? e) + (any?.logs?.join("\n") ?? "");
}
export const isErr = (e: unknown, code: string) => errName(e).includes(code);

/**
 * Make sure `stream` has a usable committed chain and return its secret.
 * Commits a fresh chain when none exists or the current one is used up.
 */
export async function ensureChain(program: SolplayProgram, operator: Keypair, stream: number): Promise<HashChain> {
  const chainPk = pdas.chain(stream);
  const acc: any = await program.account.seedChain.fetch(chainPk);
  const chainId: number = acc.chainId;
  const next = big(acc.nextIndex);
  const revealed = big(acc.revealedIndex);
  const end = big(acc.startIndex) + big(acc.len);

  const existing = chainId > 0 ? HashChain.load(stream, chainId) : null;
  if (chainId > 0 && !existing) {
    throw new Error(`stream ${stream}: on-chain chain #${chainId} has no secret file in DATA_DIR`);
  }
  // Rotate when nearly exhausted, but only once nothing is pending.
  const nearlyDone = next >= end - 5n;
  if (existing && !(nearlyDone && revealed === next)) return existing;
  if (existing && revealed !== next) return existing;

  const fresh = HashChain.generate(stream, chainId + 1, next, CHAIN_LEN);
  fresh.save(); // persist the secret BEFORE committing
  await program.methods
    .commitChain(Array.from(fresh.commit), bn(CHAIN_LEN))
    .accountsStrict({ operator: operator.publicKey, house: pdas.house(), chain: chainPk })
    .signers([operator])
    .preInstructions(priority())
    .rpc();
  log("chain", `stream ${stream}: committed chain #${chainId + 1} (${CHAIN_LEN} seeds)`);
  return fresh;
}

/** Full program logs from a failed send, for the house log. */
export function errLogs(e: unknown): string {
  const any = e as { logs?: string[]; transactionLogs?: string[] };
  const logs = any?.logs ?? any?.transactionLogs ?? [];
  return logs.filter((l) => !l.startsWith("Program data:")).slice(-12).join(" | ");
}

/** Send instructions in small groups, each with an explicit compute limit and priority fee. */
export async function sendBatched(program: SolplayProgram, ixs: TransactionInstruction[], perTx = 1) {
  for (let i = 0; i < ixs.length; i += perTx) {
    const group = ixs.slice(i, i + perTx);
    const tx = new Transaction().add(
      ComputeBudgetProgram.setComputeUnitLimit({ units: Math.min(1_400_000, 100_000 * group.length + 50_000) }),
      ...priority(),
      ...group,
    );
    await program.provider.sendAndConfirm!(tx, []);
  }
}

export function settleRoundBetIx(program: SolplayProgram, cranker: PublicKey, roundBetPk: PublicKey, rb: any) {
  return program.methods
    .settleRoundBet()
    .accountsStrict({
      cranker,
      roundBet: roundBetPk,
      round: rb.round,
      player: rb.player,
      playerState: pdas.player(rb.player),
      house: pdas.house(),
      vault: pdas.vault(),
      systemProgram: SystemProgram.programId,
    })
    .instruction();
}
