// Shared vectors with `cargo test cross_language_vectors -- --nocapture`.
import assert from "assert";
import * as f from "./fairness";

const server = new Uint8Array(32).fill(7);
const client = new Uint8Array(32).fill(9);
const bet = new Uint8Array(32).fill(3);
const ih = f.instantHash(server, client, bet);
const rh = f.roundHash(server, bet);

const expected = {
  instant_r64: 14714443699070775819n,
  crash: 489n,
  dice: 5819n,
  plinko: 4,
  mines3: 327744,
  colour: 0,
};

assert.strictEqual(f.r64(ih), expected.instant_r64);
assert.strictEqual(f.crashPointX100(ih, 100), expected.crash);
assert.strictEqual(f.diceRoll(ih), expected.dice);
assert.strictEqual(f.plinkoSlot(ih), expected.plinko);
assert.strictEqual(f.minesLayout(ih, 3), expected.mines3);
assert.strictEqual(f.colourNumber(rh), expected.colour);
assert.strictEqual(f.crashMultiplierX100(0), 100n);
assert.strictEqual(f.crashMultiplierX100(1), 103n);
assert.strictEqual(f.crashMultiplierX100(10_000), 100_000n);
const s = f.crashSlotsToReach(200n);
assert.ok(f.crashMultiplierX100(s) >= 200n && f.crashMultiplierX100(s - 1) < 200n);
assert.strictEqual(f.minesPayout(1_000_000n, 3, 1, 100), 1_125_000n);

console.log("fairness vectors match the Rust implementation ✔");
