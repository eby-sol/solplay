# How SolPlay results are produced and verified

## Seed chains

For each stream (instant games, Crash, Colour) the house service generates a secret `x` and computes

```
c[0] = x,  c[k] = sha256(c[k-1]),  k = 1..L
```

It commits `c[L]` on-chain with `commit_chain`. Seeds are then revealed in the order
`c[L-1], c[L-2], …, c[0]`. The program accepts a revealed seed `s` only if
`sha256(s) == last_hash`, then sets `last_hash = s`. So every future seed was fixed when the
chain was committed.

Each bet (instant games) or round (Crash/Colour) takes the next seed index when it is created.
Seeds must be revealed in index order, so the house cannot skip an unfavourable bet without
stalling every later bet. Players can refund a stake after `bet_timeout_slots` (instant) or
`round_timeout_secs` past betting close (rounds).

## Outcome hash

```
instant: H = sha256(server_seed || client_seed || bet_account)
round:   H = sha256(server_seed || round_account)
r       = little-endian u64 of H[0..8]
```

| Game   | Outcome                                                                    |
|--------|----------------------------------------------------------------------------|
| Dice   | `roll = r % 10000`; under: win if `roll < chance`; over: `roll >= 10000 - chance` |
| Limbo / Crash | `x = (10000 - edge) * 2^52 / (100 * (2^52 - (r >> 12)))`, clamped to [100, 100000] (×100) |
| Plinko | slot = number of 1-bits in `r & 0xFFF` (bit i = bounce direction on row i)  |
| Mines  | Fisher–Yates shuffle of tiles 0..24, step j uses `sha256(H || j)`; first `mines` tiles are mines |
| Colour | `n = r % 10`                                                               |

## Payouts (edge `e` in bps, default 100 = 1%)

| Game   | Win pays                                       | RTP   |
|--------|------------------------------------------------|-------|
| Dice   | `amount * (10000 - e) / chance_bps`            | 99%   |
| Limbo  | `amount * target`                              | 99%   |
| Crash  | `amount * cash-out multiplier`                 | 99%   |
| Mines  | `amount * (1 - e) * C(25, k) / C(25 - m, k)`   | 99%   |
| Plinko | fixed tables in `games.rs`                     | ~98.9% |
| Colour | green/red/big/small `2×(1-e)`, violet `5×(1-e)`, number `10×(1-e)` | 99% |

## Crash timing

The curve is `m(n) = 1.03^n` per slot since `start_slot` (integer fixed point, see
`crash_multiplier_x100`). `cash_out` records `m(current_slot - start_slot)`. `reveal_round` is
rejected until the curve has passed the crash point, and a cash-out at or above the crash point
loses at settlement.

The Rust code in `programs/solplay/src/games.rs` is canonical. `house/src/fairness.ts` (and its
copy in `app/src/lib/fairness.ts`) must produce identical results; `npm test` in `house/` checks
shared vectors.
