// Top up the house vault: npm run fund -- 2   (amount in SOL)
import { LAMPORTS_PER_SOL, SystemProgram } from "@solana/web3.js";
import { assertNotMainnet, loadKeypair, log, makeProgram, pdas } from "./common";
import { bn, priority } from "./onchain";

async function main() {
  const sol = Number(process.argv[2] ?? 1);
  const funder = loadKeypair(process.env.ADMIN_KEYPAIR ?? "~/.config/solana/id.json");
  const { connection, program } = makeProgram(funder);
  await assertNotMainnet(connection);
  await program.methods
    .fundVault(bn(Math.round(sol * LAMPORTS_PER_SOL)))
    .accountsStrict({ funder: funder.publicKey, house: pdas.house(), vault: pdas.vault(), systemProgram: SystemProgram.programId })
    .preInstructions(priority())
    .rpc();
  const bal = await connection.getBalance(pdas.vault());
  log("fund", `vault balance now ${bal / LAMPORTS_PER_SOL} SOL`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
