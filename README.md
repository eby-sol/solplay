# SolPlay

A provably-fair multi-game platform on **Solana devnet**: Crash, Colour prediction, Dice, Limbo, Plinko and Mines.
Every result comes from a seed the house committed on-chain before the bet, and anyone can recompute it.

> **Devnet only.** This project uses valueless test SOL. The house service refuses to run against mainnet-beta,
> and `Anchor.toml` has no mainnet entry. Running real-money games is illegal in many places
> (including India, under the Promotion and Regulation of Online Gaming Act, 2025). Don't deploy this with real
> funds without a licence and legal advice for every jurisdiction you serve.

## What's inside

```
programs/solplay/      Anchor program (Rust)
  src/games.rs         pure game math, unit-tested for RTP and fairness
  src/instructions/    admin, player, instant games, round games
  tests/integration.rs end-to-end tests through the Solana runtime
house/                 Node service: commits seed chains, runs Crash + Colour rounds, settles bets
app/                   Next.js frontend (static export), wallet adapter, all six games
docs/fairness.md       exact formulas for every outcome and payout
scripts/               IDL helpers
test-support/          test-only shim so CPIs work in native program tests
```

### Games

| Game   | Type     | How it works | Return to player |
|--------|----------|--------------|------------------|
| Crash  | rounds   | multiplier grows 3% per slot until it crashes; auto or manual cash-out | 99% |
| Colour | rounds   | number 0–9 each round; green/red/violet/big/small/number | 99% |
| Dice   | instant  | choose 1–98% chance, roll over or under | 99% |
| Limbo  | instant  | pick a target from 1.01× to 1000× | 99% |
| Plinko | instant  | 12 rows, low/medium/high risk tables | ~98.9% |
| Mines  | instant  | 5×5 grid, 1–24 mines, pick tiles up front | 99% |

The house edge is configurable (default 1%, capped at 5% by the program).

### Safety rails built in

- **Solvency.** Each bet reserves its maximum payout. A single bet can't exceed `max_payout_bps` of free vault
  liquidity, and the admin can't withdraw reserved funds.
- **Refunds.** If the house never reveals, players reclaim their stake after a timeout.
- **Self-exclusion.** Players can pause their own wallet for a day, a week or 30 days. The program enforces it,
  and it can only be extended.
- **Open odds.** Every multiplier and win chance is shown before betting.

## How fairness works (short version)

The house commits the last hash of a SHA-256 chain. Each bet or round is bound to the next seed index when it's
created. Settling requires revealing that seed, and the program checks `sha256(seed) == previous`. Instant games
also mix in a seed chosen by the player's browser. The frontend recomputes every result and shows a
"Verified" proof. Full details are in [docs/fairness.md](docs/fairness.md).

Trust model: the house service knows round seeds in advance (as with any commit-reveal casino). It can't change
outcomes, but it could stop settling. Ordered reveals plus refunds make that visible and recoverable. For a
trustless upgrade, swap the seed chains for a VRF (Switchboard On-Demand or ORAO). The game math in `games.rs`
takes any 32-byte hash.

## Run it on devnet

### 1. Prerequisites

- Rust (via rustup), Node 20+
- **Solana/Agave CLI 4.3 or newer.** Devnet only accepts sBPF v3 programs for new deploys (SIMD-0500), and
  older tools build the legacy v0 format, which fails with `invalid account data for instruction`:
  ```bash
  sh -c "$(curl -sSfL https://release.anza.xyz/v4.3.0/install)"
  cargo build-sbf --version        # platform-tools v1.57 or newer
  ```
- **Anchor CLI 0.32.3:** `avm install 0.32.3 && avm use 0.32.3`
- A devnet wallet with SOL: `solana config set --url devnet && solana-keygen new && solana airdrop 2`
  (or use [faucet.solana.com](https://faucet.solana.com)). You need about 6 SOL to deploy and fund the vault.

### 2. Build and deploy the program

```bash
anchor keys sync          # writes YOUR program id into lib.rs and Anchor.toml
./scripts/build.sh        # builds sBPF v3 + IDL, checks the format, copies the IDL into house/ and app/
anchor deploy --provider.cluster devnet
```

Don't use plain `anchor build` here: Anchor 0.32 builds the legacy format by default. If a deploy fails,
`solana program close --buffers` returns the SOL held in the half-written buffer.

### 3. Set up and start the house

```bash
cd house
cp .env.example .env      # point ADMIN_KEYPAIR at your devnet wallet
npm install
npm run setup             # creates house + vault (1 SOL), seed chains, operator key
npm start                 # settles bets, runs Crash and Colour rounds
```

`house/data/` holds the secret seed chains. Back it up and never commit it. If it's lost, pending bets
can only be refunded. Top up the vault any time with `npm run fund -- 2`.

Change settings on the live house without redeploying, e.g. longer betting windows or a pause:
`CRASH_BETTING_SECS=15 COLOUR_BETTING_SECS=40 npm run config` or `PAUSED=true npm run config`.

Setup options (env vars): `EDGE_BPS`, `MAX_PAYOUT_BPS`, `MIN_BET_LAMPORTS`, `MAX_BET_LAMPORTS`,
`CRASH_BETTING_SECS`, `COLOUR_BETTING_SECS`, `BET_TIMEOUT_SLOTS`, `ROUND_TIMEOUT_SECS`, `INITIAL_FUNDING_SOL`, `CHAIN_LEN`.

### 4. Run the frontend

```bash
cd app
cp .env.example .env.local   # optional: a faster devnet RPC (Helius, QuickNode, Triton)
npm install
npm run dev                  # http://localhost:3000
npm run build                # static site in app/out — host on Vercel, Netlify, GitHub Pages…
```

Switch your wallet (Phantom, Solflare, Backpack) to devnet before connecting.

**Use a dedicated devnet RPC.** The public `api.devnet.solana.com` rate-limits hard (HTTP 429), and the
site and house service together exceed it quickly. A free key from Helius, QuickNode or Triton works:
set `RPC_URL` in `house/.env` and `NEXT_PUBLIC_RPC_URL` in `app/.env.local`, then restart both.

## Tests

```bash
cargo test --release                       # 11 math tests: RTPs, distributions, hash chain, colour rules
cargo test --release --test integration    # 8 end-to-end tests, every instruction through the Solana runtime
cd house && npm test                       # TypeScript game math matches Rust bit for bit
```

The integration tests cover: all four instant games paying exactly what the math says, wrong and out-of-order
seeds rejected, parameter and limit checks, self-exclusion, refunds and late reveals, a full Colour round with every
bet type, a Crash round with auto and manual cash-outs, round refunds, and admin/operator permissions.

No Solana toolchain? `python3 scripts/build-idl.py` regenerates the IDL using only `cargo`.

## Ideas for next steps

- Swap seed chains for Switchboard/ORAO VRF so the house can't see results in advance
- Rummy/card tables: an off-chain dealer server with on-chain escrow and settlement
- SPL-token chips instead of SOL; per-game edge settings
- An indexer (Helius webhooks) for full bet history and live feeds across sessions
