// One-time setup: create the house + vault, the three seed-chain accounts,
// and commit the first chains. Run with: npm run setup
import fs from "fs";
import { Keypair, LAMPORTS_PER_SOL, SystemProgram, Transaction } from "@solana/web3.js";
import { assertNotMainnet, loadKeypair, log, makeProgram, pdas } from "./common";
import { bn, ensureChain, priority } from "./onchain";
import { STREAM } from "./fairness";

const env = (k: string, d: number) => Number(process.env[k] ?? d);

async function main() {
  const admin = loadKeypair(process.env.ADMIN_KEYPAIR ?? "~/.config/solana/id.json");
  const opPath = process.env.OPERATOR_KEYPAIR ?? "./operator.json";
  if (!fs.existsSync(opPath)) {
    const kp = Keypair.generate();
    fs.writeFileSync(opPath, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 });
    log("setup", `generated operator keypair ${kp.publicKey.toBase58()} -> ${opPath}`);
  }
  const operator = loadKeypair(opPath);
  const { connection, program, provider } = makeProgram(admin);
  await assertNotMainnet(connection);

  log("setup", "program", program.programId.toBase58());
  log("setup", "admin", admin.publicKey.toBase58(), "operator", operator.publicKey.toBase58());

  // Operator pays tx fees and temporary round rent.
  const opBal = await connection.getBalance(operator.publicKey);
  const opTarget = env("OPERATOR_FUNDING_SOL", 0.5) * LAMPORTS_PER_SOL;
  if (opBal < opTarget / 2) {
    await provider.sendAndConfirm(
      new Transaction().add(
        SystemProgram.transfer({ fromPubkey: admin.publicKey, toPubkey: operator.publicKey, lamports: opTarget - opBal }),
      ),
    );
    log("setup", `funded operator with ${(opTarget - opBal) / LAMPORTS_PER_SOL} SOL`);
  }

  const housePk = pdas.house();
  if (!(await connection.getAccountInfo(housePk))) {
    const cfg = {
      operator: operator.publicKey,
      edgeBps: env("EDGE_BPS", 100), // 1%
      maxPayoutBps: env("MAX_PAYOUT_BPS", 500), // 5% of free vault per bet
      minBet: bn(env("MIN_BET_LAMPORTS", 1_000_000)), // 0.001 SOL
      maxBet: bn(env("MAX_BET_LAMPORTS", 1_000_000_000)), // 1 SOL
      crashBettingSecs: env("CRASH_BETTING_SECS", 15),
      colourBettingSecs: env("COLOUR_BETTING_SECS", 40),
      betTimeoutSlots: bn(env("BET_TIMEOUT_SLOTS", 1500)),
      roundTimeoutSecs: env("ROUND_TIMEOUT_SECS", 600),
      paused: false,
    };
    const funding = env("INITIAL_FUNDING_SOL", 1) * LAMPORTS_PER_SOL;
    await program.methods
      .initialize(cfg, bn(funding))
      .accountsStrict({
        admin: admin.publicKey,
        house: housePk,
        vault: pdas.vault(),
        systemProgram: SystemProgram.programId,
      })
      .preInstructions(priority())
      .rpc();
    log("setup", `house initialised, vault funded with ${funding / LAMPORTS_PER_SOL} SOL`);
  } else {
    log("setup", "house already exists");
  }

  for (const stream of [STREAM.INSTANT, STREAM.CRASH, STREAM.COLOUR]) {
    const chainPk = pdas.chain(stream);
    if (!(await connection.getAccountInfo(chainPk))) {
      await program.methods
        .initChain(stream)
        .accountsStrict({ admin: admin.publicKey, house: housePk, chain: chainPk, systemProgram: SystemProgram.programId })
        .preInstructions(priority())
        .rpc();
      log("setup", `chain account for stream ${stream} created`);
    }
    await ensureChain(makeProgram(operator).program, operator, stream);
  }
  log("setup", "done. Start the house service with: npm start");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
