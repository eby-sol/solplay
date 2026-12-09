// Prints everything needed to diagnose the house: npm run status
import { LAMPORTS_PER_SOL } from "@solana/web3.js";
import fs from "fs";
import { PROGRAM_ID, RPC_URL, loadKeypair, makeProgram, pdas } from "./common";
import { big } from "./onchain";

const sol = (l: bigint | number) => (Number(l) / LAMPORTS_PER_SOL).toFixed(4);

async function main() {
  const opPath = process.env.OPERATOR_KEYPAIR ?? "./operator.json";
  const operator = loadKeypair(opPath);
  const { connection, program } = makeProgram(operator);
  console.log("RPC         ", RPC_URL.replace(/api-key=[^&]+/, "api-key=***"));
  console.log("program     ", PROGRAM_ID.toBase58());
  const prog = await connection.getAccountInfo(PROGRAM_ID);
  console.log("deployed    ", prog ? `yes (executable=${prog.executable})` : "NO - program not found on this cluster");

  const h = await program.account.house.fetchNullable(pdas.house());
  if (!h) {
    console.log("house        NOT INITIALISED - run: npm run setup");
    return;
  }
  const vault = BigInt(await connection.getBalance(pdas.vault()));
  const free = vault - 890_880n;
  const reserved = big(h.reserved);
  const maxWin = ((free - reserved) * BigInt(h.maxPayoutBps)) / 10_000n;
  console.log("operator    ", h.operator.toBase58(), h.operator.equals(operator.publicKey) ? "(matches operator.json)" : "(DOES NOT MATCH operator.json)");
  console.log("operator SOL", sol(await connection.getBalance(operator.publicKey)));
  console.log("vault SOL   ", sol(vault), "| reserved for open bets", sol(reserved));
  console.log("max win/bet ", sol(maxWin > 0n ? maxWin : 0n), `SOL (max_payout_bps=${h.maxPayoutBps})`);
  console.log("bets        ", sol(big(h.minBet)), "to", sol(big(h.maxBet)), "SOL | edge", h.edgeBps, "bps | paused", h.paused);
  console.log("windows     ", `crash ${h.crashBettingSecs}s, colour ${h.colourBettingSecs}s`);
  console.log("rounds      ", `crash #${h.crashRoundId}, colour #${h.colourRoundId} | settled bets ${h.totalBets}`);

  for (const [s, name] of [[0, "instant"], [1, "crash"], [2, "colour"]] as const) {
    const c = await program.account.seedChain.fetchNullable(pdas.chain(s));
    if (!c) { console.log(`chain ${name.padEnd(7)}`, "MISSING"); continue; }
    const secret = fs.existsSync(`${process.env.DATA_DIR ?? "./data"}/chain-${s}-${c.chainId}.json`);
    const pending = big(c.nextIndex) - big(c.revealedIndex);
    const left = big(c.startIndex) + big(c.len) - big(c.nextIndex);
    console.log(`chain ${name.padEnd(7)}`, `#${c.chainId} | unsettled ${pending} | seeds left ${left} | secret file ${secret ? "ok" : "MISSING"}`);
  }
  const bets = await program.account.instantBet.all();
  const now = await connection.getSlot();
  for (const b of bets.slice(0, 5)) {
    console.log("open bet    ", b.publicKey.toBase58().slice(0, 8), `game ${b.account.game}`, `seed #${b.account.seedIndex}`, `age ${now - Number(b.account.placedSlot)} slots`, b.account.status === 1 ? "(refunded)" : "");
  }
}

main().catch((e) => {
  console.error("status failed:", e?.message ?? e);
  process.exit(1);
});
