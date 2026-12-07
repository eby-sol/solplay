import "dotenv/config";
import fs from "fs";
import os from "os";
import path from "path";
import { AnchorProvider, Program, Wallet, Idl } from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import idl from "./idl/solplay.json";
import type { Solplay } from "./idl/solplay";
export type SolplayProgram = Program<Solplay>;

export const RPC_URL = process.env.RPC_URL ?? "https://api.devnet.solana.com";
export const DATA_DIR = path.resolve(process.env.DATA_DIR ?? "./data");
export const CHAIN_LEN = Number(process.env.CHAIN_LEN ?? 50_000);
export const PROGRAM_ID = new PublicKey((idl as Idl).address);

const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";

export function loadKeypair(p: string): Keypair {
  const file = p.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : p;
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(file, "utf8"))));
}

/** Refuses to talk to mainnet-beta. This project is for devnet/localnet only. */
export async function assertNotMainnet(connection: Connection) {
  const genesis = await connection.getGenesisHash();
  if (genesis === MAINNET_GENESIS) {
    throw new Error("Refusing to run against mainnet-beta. SolPlay is devnet-only.");
  }
}

export function makeProgram(signer: Keypair) {
  const connection = new Connection(RPC_URL, "confirmed");
  const provider = new AnchorProvider(connection, new Wallet(signer), { commitment: "confirmed" });
  const program = new Program<Solplay>(idl as Solplay, provider);
  return { connection, provider, program };
}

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

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function log(scope: string, ...args: unknown[]) {
  console.log(new Date().toISOString().slice(11, 19), `[${scope}]`, ...args);
}
