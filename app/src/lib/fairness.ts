// Copied from house/src/fairness.ts. Keep both in sync.
// TypeScript port of programs/solplay/src/games.rs.
// Used by the house service to time crash rounds and by the frontend's
// "verify" panel. Must stay bit-for-bit identical to the Rust version
// (see fairness.test.ts for shared vectors).
import { sha256 } from "@noble/hashes/sha2";
import { Buffer } from "buffer";

export const BPS = 10_000n;
export const MAX_MULT_X100 = 100_000n;
export const MIN_TARGET_X100 = 101n;
export const PLINKO_TABLES: number[][] = [
  [1000, 300, 160, 140, 110, 100, 50, 100, 110, 140, 160, 300, 1000],
  [3000, 1100, 400, 200, 110, 60, 30, 60, 110, 200, 400, 1100, 3000],
  [17000, 2400, 800, 200, 70, 20, 20, 20, 70, 200, 800, 2400, 17000],
];
const PPM = 1_000_000n;
const CRASH_GROWTH_PPM = 1_030_000n;

export const GAME = { DICE: 0, LIMBO: 1, PLINKO: 2, MINES: 3, CRASH: 10, COLOUR: 11 } as const;
export const STREAM = { INSTANT: 0, CRASH: 1, COLOUR: 2 } as const;
export const COLOUR = { GREEN: 0, RED: 1, VIOLET: 2, BIG: 3, SMALL: 4, NUMBER_BASE: 10 } as const;

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export const hash = (...parts: Uint8Array[]) => sha256(concat(...parts));

export function r64(h: Uint8Array): bigint {
  let v = 0n;
  for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(h[i]);
  return v;
}

export const instantHash = (serverSeed: Uint8Array, clientSeed: Uint8Array, bet: Uint8Array) =>
  hash(serverSeed, clientSeed, bet);
export const roundHash = (serverSeed: Uint8Array, round: Uint8Array) => hash(serverSeed, round);
export const seedMatchesCommit = (seed: Uint8Array, commit: Uint8Array) =>
  Buffer.from(hash(seed)).equals(Buffer.from(commit));

export function crashPointX100(h: Uint8Array, edgeBps: number): bigint {
  const e = 1n << 52n;
  const r = r64(h) >> 12n;
  const x = ((BPS - BigInt(edgeBps)) * e) / ((e - r) * 100n);
  return x < 100n ? 100n : x > MAX_MULT_X100 ? MAX_MULT_X100 : x;
}

export function crashMultiplierX100(slots: number): bigint {
  let m = PPM;
  for (let i = 0; i < slots; i++) {
    m = (m * CRASH_GROWTH_PPM) / PPM;
    if (m >= (MAX_MULT_X100 * PPM) / 100n) return MAX_MULT_X100;
  }
  return m / (PPM / 100n);
}

export function crashSlotsToReach(crashX100: bigint): number {
  let n = 0;
  while (crashMultiplierX100(n) < crashX100) n++;
  return n;
}

export const diceRoll = (h: Uint8Array) => r64(h) % BPS;
export const diceWins = (roll: bigint, chanceBps: number, over: boolean) =>
  over ? roll >= BPS - BigInt(chanceBps) : roll < BigInt(chanceBps);
export const dicePayout = (amount: bigint, chanceBps: number, edgeBps: number) =>
  (amount * (BPS - BigInt(edgeBps))) / BigInt(chanceBps);

function popcount(v: bigint): number {
  let c = 0;
  while (v > 0n) {
    c += Number(v & 1n);
    v >>= 1n;
  }
  return c;
}

export const plinkoSlot = (h: Uint8Array) => popcount(r64(h) & 0xfffn);

export function minesLayout(h: Uint8Array, mines: number): number {
  const tiles = Array.from({ length: 25 }, (_, i) => i);
  let counter = 0;
  for (let i = 24; i > 0; i--) {
    const rh = hash(h, Uint8Array.of(counter & 0xff));
    counter++;
    const j = Number(r64(rh) % BigInt(i + 1));
    [tiles[i], tiles[j]] = [tiles[j], tiles[i]];
  }
  let mask = 0;
  for (let k = 0; k < mines; k++) mask |= 1 << tiles[k];
  return mask >>> 0;
}

export function choose(n: number, k: number): bigint {
  if (k > n) return 0n;
  k = Math.min(k, n - k);
  let r = 1n;
  for (let i = 0; i < k; i++) r = (r * BigInt(n - i)) / BigInt(i + 1);
  return r;
}

export function minesPayout(amount: bigint, mines: number, picks: number, edgeBps: number): bigint {
  return (amount * (BPS - BigInt(edgeBps)) * choose(25, picks)) / (BPS * choose(25 - mines, picks));
}

export const colourNumber = (h: Uint8Array) => Number(r64(h) % 10n);
export function colourWins(sel: number, n: number): boolean {
  switch (sel) {
    case COLOUR.GREEN: return n % 2 === 1;
    case COLOUR.RED: return n % 2 === 0;
    case COLOUR.VIOLET: return n === 0 || n === 5;
    case COLOUR.BIG: return n >= 5;
    case COLOUR.SMALL: return n < 5;
    default: return sel - COLOUR.NUMBER_BASE === n;
  }
}
export const colourFairMultX100 = (sel: number) =>
  sel <= COLOUR.SMALL ? (sel === COLOUR.VIOLET ? 500n : 200n) : 1000n;
export const colourPayout = (amount: bigint, sel: number, edgeBps: number) =>
  (amount * colourFairMultX100(sel) * (BPS - BigInt(edgeBps))) / (100n * BPS);
export const multPayout = (amount: bigint, multX100: bigint) => (amount * multX100) / 100n;

/** Recompute an instant bet outcome exactly as the program does. */
export function instantOutcome(
  game: number,
  paramA: number,
  paramB: number,
  amount: bigint,
  edgeBps: number,
  h: Uint8Array,
): { outcome: bigint; payout: bigint } {
  switch (game) {
    case GAME.DICE: {
      const roll = diceRoll(h);
      const win = diceWins(roll, paramA, paramB === 1);
      return { outcome: roll, payout: win ? dicePayout(amount, paramA, edgeBps) : 0n };
    }
    case GAME.LIMBO: {
      const res = crashPointX100(h, edgeBps);
      return { outcome: res, payout: res >= BigInt(paramA) ? multPayout(amount, BigInt(paramA)) : 0n };
    }
    case GAME.PLINKO: {
      const slot = plinkoSlot(h);
      return { outcome: BigInt(slot), payout: multPayout(amount, BigInt(PLINKO_TABLES[paramA][slot])) };
    }
    case GAME.MINES: {
      const layout = minesLayout(h, paramA);
      const picks = popcount(BigInt(paramB));
      const win = (layout & paramB) === 0;
      return { outcome: BigInt(layout), payout: win ? minesPayout(amount, paramA, picks, edgeBps) : 0n };
    }
  }
  return { outcome: 0n, payout: 0n };
}
