//! Pure, deterministic game math. Everything here is shared logic that the
//! frontend's "verify" panel re-implements, so keep it integer-only.
//!
//! Randomness source (see docs/fairness.md):
//!   instant bet: H = sha256(server_seed || client_seed || bet_pubkey)
//!   round:       H = sha256(server_seed || round_pubkey)
//!   r = u64::from_le_bytes(H[0..8])

use solana_sha256_hasher::hashv;

pub const BPS: u64 = 10_000;

/// Crash / Limbo results are capped at 1000.00x.
pub const MAX_MULT_X100: u64 = 100_000;
/// Smallest target a player may choose for Crash / Limbo (1.01x).
pub const MIN_TARGET_X100: u64 = 101;

pub const DICE_MIN_CHANCE_BPS: u64 = 100; // 1%
pub const DICE_MAX_CHANCE_BPS: u64 = 9_800; // 98%

pub const PLINKO_ROWS: u32 = 12;
/// Plinko multipliers (x100) per landing slot for 12 rows. RTP ~98.9% each.
pub const PLINKO_TABLES: [[u64; 13]; 3] = [
    // low risk
    [1000, 300, 160, 140, 110, 100, 50, 100, 110, 140, 160, 300, 1000],
    // medium risk
    [3000, 1100, 400, 200, 110, 60, 30, 60, 110, 200, 400, 1100, 3000],
    // high risk
    [17000, 2400, 800, 200, 70, 20, 20, 20, 70, 200, 800, 2400, 17000],
];

pub const MINES_TILES: u32 = 25;

/// Crash curve: the multiplier grows 3% per slot (~400ms), fixed point 1e6.
pub const CRASH_GROWTH_PPM: u64 = 1_030_000;
pub const PPM: u64 = 1_000_000;

// ---------------------------------------------------------------- randomness

pub fn instant_hash(server_seed: &[u8; 32], client_seed: &[u8; 32], bet: &[u8; 32]) -> [u8; 32] {
    hashv(&[server_seed, client_seed, bet]).to_bytes()
}

pub fn round_hash(server_seed: &[u8; 32], round: &[u8; 32]) -> [u8; 32] {
    hashv(&[server_seed, round]).to_bytes()
}

pub fn seed_matches_commit(server_seed: &[u8; 32], commit: &[u8; 32]) -> bool {
    hashv(&[server_seed]).to_bytes() == *commit
}

pub fn r64(h: &[u8; 32]) -> u64 {
    let mut b = [0u8; 8];
    b.copy_from_slice(&h[0..8]);
    u64::from_le_bytes(b)
}

// ---------------------------------------------------------------- crash/limbo

/// Multiplier (x100) produced by hash `h` with the given house edge.
/// P(result >= T) = (1 - edge) * 100 / T for T in [100, cap].
pub fn crash_point_x100(h: &[u8; 32], edge_bps: u64) -> u64 {
    let e: u128 = 1u128 << 52;
    let r: u128 = (r64(h) >> 12) as u128; // 52 uniform bits
    let num = (BPS - edge_bps) as u128 * e;
    let den = (e - r) * 100;
    let x = (num / den) as u64;
    x.clamp(100, MAX_MULT_X100)
}

/// Multiplier (x100) shown `slots` slots after a crash round started.
pub fn crash_multiplier_x100(slots: u64) -> u64 {
    let mut m: u64 = PPM;
    let mut i = 0;
    while i < slots {
        m = m * CRASH_GROWTH_PPM / PPM;
        if m >= MAX_MULT_X100 * PPM / 100 {
            return MAX_MULT_X100;
        }
        i += 1;
    }
    m / (PPM / 100)
}

/// First slot offset at which the curve reaches `crash_x100`.
pub fn crash_slots_to_reach(crash_x100: u64) -> u64 {
    let mut n = 0;
    while crash_multiplier_x100(n) < crash_x100 {
        n += 1;
    }
    n
}

// ---------------------------------------------------------------- dice

/// Roll in [0, 9999].
pub fn dice_roll(h: &[u8; 32]) -> u64 {
    r64(h) % BPS
}

/// `over == false`: win when roll < chance. `over == true`: win when roll >= 10000 - chance.
pub fn dice_wins(roll: u64, chance_bps: u64, over: bool) -> bool {
    if over {
        roll >= BPS - chance_bps
    } else {
        roll < chance_bps
    }
}

/// Payout for a winning dice bet: amount * (1 - edge) / chance.
pub fn dice_payout(amount: u64, chance_bps: u64, edge_bps: u64) -> u64 {
    (amount as u128 * (BPS - edge_bps) as u128 / chance_bps as u128) as u64
}

// ---------------------------------------------------------------- plinko

/// Landing slot 0..=12: number of "right" bounces among 12 fair coin flips.
pub fn plinko_slot(h: &[u8; 32]) -> u32 {
    (r64(h) & ((1u64 << PLINKO_ROWS) - 1)).count_ones()
}

pub fn plinko_max_mult_x100(risk: usize) -> u64 {
    PLINKO_TABLES[risk][0]
}

// ---------------------------------------------------------------- mines

/// Bitmask (bits 0..25) of the `mines` mine positions, from a hash-driven
/// Fisher-Yates shuffle.
pub fn mines_layout(h: &[u8; 32], mines: u32) -> u32 {
    let mut tiles: [u8; 25] = [0; 25];
    let mut i = 0;
    while i < 25 {
        tiles[i] = i as u8;
        i += 1;
    }
    let mut counter: u8 = 0;
    let mut i = 24usize;
    while i > 0 {
        let rh = hashv(&[&h[..], &[counter]]).to_bytes();
        counter = counter.wrapping_add(1);
        let j = (r64(&rh) % (i as u64 + 1)) as usize;
        tiles.swap(i, j);
        i -= 1;
    }
    let mut mask = 0u32;
    for t in tiles.iter().take(mines as usize) {
        mask |= 1 << t;
    }
    mask
}

pub fn choose(n: u64, k: u64) -> u64 {
    if k > n {
        return 0;
    }
    let k = k.min(n - k);
    let mut r: u64 = 1;
    for i in 0..k {
        r = r * (n - i) / (i + 1);
    }
    r
}

/// Payout for surviving `picks` tiles with `mines` mines: amount * (1-edge) / P(survive).
pub fn mines_payout(amount: u64, mines: u32, picks: u32, edge_bps: u64) -> u64 {
    let total = choose(MINES_TILES as u64, picks as u64) as u128;
    let safe = choose((MINES_TILES - mines) as u64, picks as u64) as u128;
    (amount as u128 * (BPS - edge_bps) as u128 * total / (BPS as u128 * safe)) as u64
}

// ---------------------------------------------------------------- colour

pub const COLOUR_GREEN: u8 = 0;
pub const COLOUR_RED: u8 = 1;
pub const COLOUR_VIOLET: u8 = 2;
pub const COLOUR_BIG: u8 = 3;
pub const COLOUR_SMALL: u8 = 4;
/// Selections 10..=19 are "number 0..9".
pub const COLOUR_NUMBER_BASE: u8 = 10;

pub fn colour_number(h: &[u8; 32]) -> u64 {
    r64(h) % 10
}

pub fn colour_selection_valid(sel: u8) -> bool {
    sel <= COLOUR_SMALL || (COLOUR_NUMBER_BASE..COLOUR_NUMBER_BASE + 10).contains(&sel)
}

/// Green: 1,3,5,7,9  Red: 0,2,4,6,8  Violet: 0,5  Big: 5-9  Small: 0-4
pub fn colour_wins(sel: u8, n: u64) -> bool {
    match sel {
        COLOUR_GREEN => n % 2 == 1,
        COLOUR_RED => n % 2 == 0,
        COLOUR_VIOLET => n == 0 || n == 5,
        COLOUR_BIG => n >= 5,
        COLOUR_SMALL => n < 5,
        s => (s - COLOUR_NUMBER_BASE) as u64 == n,
    }
}

/// Fair multiplier (x100, before edge) = 100 / probability.
pub fn colour_fair_mult_x100(sel: u8) -> u64 {
    match sel {
        COLOUR_GREEN | COLOUR_RED | COLOUR_BIG | COLOUR_SMALL => 200,
        COLOUR_VIOLET => 500,
        _ => 1000,
    }
}

pub fn colour_payout(amount: u64, sel: u8, edge_bps: u64) -> u64 {
    (amount as u128 * colour_fair_mult_x100(sel) as u128 * (BPS - edge_bps) as u128
        / (100 * BPS as u128)) as u64
}

pub fn mult_payout(amount: u64, mult_x100: u64) -> u64 {
    (amount as u128 * mult_x100 as u128 / 100) as u64
}

// ---------------------------------------------------------------- tests

#[cfg(test)]
mod tests {
    use super::*;

    fn h(i: u64) -> [u8; 32] {
        hashv(&[&i.to_le_bytes()]).to_bytes()
    }

    #[test]
    fn plinko_rtp_in_range() {
        for risk in 0..3 {
            let mut ev = 0f64;
            for k in 0..=12u64 {
                ev += choose(12, k) as f64 / 4096.0 * PLINKO_TABLES[risk][k as usize] as f64 / 100.0;
            }
            assert!(ev > 0.985 && ev < 0.995, "risk {risk} rtp {ev}");
        }
    }

    #[test]
    fn plinko_slots_distributed() {
        let mut counts = [0u64; 13];
        for i in 0..200_000 {
            counts[plinko_slot(&h(i)) as usize] += 1;
        }
        let mid = counts[6] as f64 / 200_000.0;
        assert!((mid - 924.0 / 4096.0).abs() < 0.01);
    }

    #[test]
    fn crash_distribution_matches_edge() {
        let n = 200_000u64;
        for target in [150u64, 200, 1000] {
            let wins = (0..n).filter(|i| crash_point_x100(&h(*i), 100) >= target).count() as f64;
            let expected = 0.99 * 100.0 / target as f64;
            let got = wins / n as f64;
            assert!((got - expected).abs() < 0.01, "target {target}: {got} vs {expected}");
        }
    }

    #[test]
    fn crash_curve_monotonic_and_capped() {
        assert_eq!(crash_multiplier_x100(0), 100);
        assert_eq!(crash_multiplier_x100(1), 103);
        let mut prev = 0;
        for s in 0..400 {
            let m = crash_multiplier_x100(s);
            assert!(m >= prev);
            prev = m;
        }
        assert_eq!(crash_multiplier_x100(10_000), MAX_MULT_X100);
        let s = crash_slots_to_reach(200);
        assert!(crash_multiplier_x100(s) >= 200 && crash_multiplier_x100(s - 1) < 200);
    }

    #[test]
    fn dice_rtp() {
        let n = 200_000u64;
        let amount = 1_000_000u64;
        for (chance, over) in [(4950u64, false), (4950, true), (1000, false), (9000, true)] {
            let mut paid = 0u128;
            for i in 0..n {
                if dice_wins(dice_roll(&h(i)), chance, over) {
                    paid += dice_payout(amount, chance, 100) as u128;
                }
            }
            let rtp = paid as f64 / (amount as f64 * n as f64);
            assert!((rtp - 0.99).abs() < 0.02, "chance {chance} over {over}: {rtp}");
        }
    }

    #[test]
    fn mines_layout_has_right_count_and_payout_is_fair() {
        for m in 1..=24u32 {
            assert_eq!(mines_layout(&h(m as u64), m).count_ones(), m);
        }
        // exact EV: P(survive) * payout == amount * (1 - edge)
        let amount = 1_000_000_000u64;
        for m in [1u32, 3, 5, 10, 24] {
            for k in 1..=(25 - m) {
                let p = choose(25 - m as u64, k as u64) as f64 / choose(25, k as u64) as f64;
                let ev = p * mines_payout(amount, m, k, 100) as f64 / amount as f64;
                assert!((ev - 0.99).abs() < 1e-6, "m{m} k{k} ev {ev}");
            }
        }
    }

    #[test]
    fn mines_empirical_survival() {
        let n = 50_000u64;
        let pick = 0b111u32; // tiles 0,1,2
        let survived = (0..n).filter(|i| mines_layout(&h(*i), 3) & pick == 0).count() as f64;
        let expected = choose(22, 3) as f64 / choose(25, 3) as f64;
        assert!((survived / n as f64 - expected).abs() < 0.01);
    }

    #[test]
    fn colour_rules() {
        let wins = |sel| (0..10).filter(|n| colour_wins(sel, *n)).count();
        assert_eq!(wins(COLOUR_GREEN), 5);
        assert_eq!(wins(COLOUR_RED), 5);
        assert_eq!(wins(COLOUR_VIOLET), 2);
        assert_eq!(wins(COLOUR_BIG), 5);
        assert_eq!(wins(COLOUR_SMALL), 5);
        assert_eq!(wins(COLOUR_NUMBER_BASE + 7), 1);
        assert!(colour_wins(COLOUR_NUMBER_BASE + 7, 7));
        assert!(!colour_selection_valid(5));
        assert!(!colour_selection_valid(20));
        // EV of every selection equals 1 - edge
        for sel in [0u8, 1, 2, 3, 4, 10, 15, 19] {
            let p = wins(sel) as f64 / 10.0;
            let ev = p * colour_payout(1_000_000, sel, 200) as f64 / 1_000_000.0;
            assert!((ev - 0.98).abs() < 1e-9, "sel {sel}: {ev}");
        }
    }

    #[test]
    fn hash_chain_verifies() {
        let s2 = h(42);
        let s1 = hashv(&[&s2]).to_bytes();
        let commit = hashv(&[&s1]).to_bytes();
        assert!(seed_matches_commit(&s1, &commit));
        assert!(seed_matches_commit(&s2, &s1));
        assert!(!seed_matches_commit(&s2, &commit));
    }

    /// Fixed vectors shared with the TypeScript implementation (house/src/fairness.ts).
    #[test]
    fn cross_language_vectors() {
        let server = [7u8; 32];
        let client = [9u8; 32];
        let bet = [3u8; 32];
        let ih = instant_hash(&server, &client, &bet);
        let rh = round_hash(&server, &bet);
        println!("VECTOR instant_r64={} crash={} dice={} plinko={} mines3={} colour={}",
            r64(&ih), crash_point_x100(&ih, 100), dice_roll(&ih), plinko_slot(&ih),
            mines_layout(&ih, 3), colour_number(&rh));
    }
}
