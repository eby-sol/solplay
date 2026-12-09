// Change house settings on the deployed program (admin only).
// Only the values you set are changed; everything else is kept.
//   CRASH_BETTING_SECS=15 COLOUR_BETTING_SECS=40 npm run config
//   PAUSED=true npm run config          (stop new bets)
import { assertNotMainnet, loadKeypair, log, makeProgram, pdas } from "./common";
import { bn, priority } from "./onchain";

const num = (k: string, cur: number) => (process.env[k] !== undefined ? Number(process.env[k]) : cur);

async function main() {
  const admin = loadKeypair(process.env.ADMIN_KEYPAIR ?? "~/.config/solana/id.json");
  const { connection, program } = makeProgram(admin);
  await assertNotMainnet(connection);
  const h = await program.account.house.fetch(pdas.house());
  const cfg = {
    operator: h.operator,
    edgeBps: num("EDGE_BPS", h.edgeBps),
    maxPayoutBps: num("MAX_PAYOUT_BPS", h.maxPayoutBps),
    minBet: bn(num("MIN_BET_LAMPORTS", Number(h.minBet))),
    maxBet: bn(num("MAX_BET_LAMPORTS", Number(h.maxBet))),
    crashBettingSecs: num("CRASH_BETTING_SECS", h.crashBettingSecs),
    colourBettingSecs: num("COLOUR_BETTING_SECS", h.colourBettingSecs),
    betTimeoutSlots: bn(num("BET_TIMEOUT_SLOTS", Number(h.betTimeoutSlots))),
    roundTimeoutSecs: num("ROUND_TIMEOUT_SECS", h.roundTimeoutSecs),
    paused: process.env.PAUSED !== undefined ? process.env.PAUSED === "true" : h.paused,
  };
  await program.methods
    .updateConfig(cfg, null)
    .accountsStrict({ admin: admin.publicKey, house: pdas.house() })
    .preInstructions(priority())
    .rpc();
  log("config", "updated:", {
    edgeBps: cfg.edgeBps,
    crashBettingSecs: cfg.crashBettingSecs,
    colourBettingSecs: cfg.colourBettingSecs,
    minBet: cfg.minBet.toString(),
    maxBet: cfg.maxBet.toString(),
    paused: cfg.paused,
  });
  log("config", "new rounds use these settings; the round in progress keeps its old timing");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
