use anchor_lang::prelude::*;

pub const HOUSE_SEED: &[u8] = b"house";
pub const VAULT_SEED: &[u8] = b"vault";
pub const CHAIN_SEED: &[u8] = b"chain";
pub const PLAYER_SEED: &[u8] = b"player";
pub const BET_SEED: &[u8] = b"bet";
pub const ROUND_SEED: &[u8] = b"round";
pub const ROUND_BET_SEED: &[u8] = b"rbet";

/// Independent hash chains, so a slow crash round never blocks instant bets.
pub const STREAM_INSTANT: u8 = 0;
pub const STREAM_CRASH: u8 = 1;
pub const STREAM_COLOUR: u8 = 2;

pub const GAME_DICE: u8 = 0;
pub const GAME_LIMBO: u8 = 1;
pub const GAME_PLINKO: u8 = 2;
pub const GAME_MINES: u8 = 3;
pub const GAME_CRASH: u8 = 10;
pub const GAME_COLOUR: u8 = 11;

pub const STATUS_PENDING: u8 = 0;
pub const STATUS_REFUNDED: u8 = 1;

pub const ROUND_OPEN: u8 = 0;
pub const ROUND_RUNNING: u8 = 1;
pub const ROUND_REVEALED: u8 = 2;

#[account]
#[derive(InitSpace)]
pub struct House {
    pub admin: Pubkey,
    /// Key that runs rounds (the house service). Seeds can be revealed by anyone.
    pub operator: Pubkey,
    pub edge_bps: u16,
    /// Max potential payout of a single bet, as bps of free vault balance.
    pub max_payout_bps: u16,
    pub min_bet: u64,
    pub max_bet: u64,
    pub paused: bool,
    /// Sum of max payouts of all unsettled bets.
    pub reserved: u64,
    pub crash_betting_secs: u32,
    pub colour_betting_secs: u32,
    /// After this many slots an unsettled instant bet can be refunded.
    pub bet_timeout_slots: u64,
    /// After this many seconds past betting close an unrevealed round bet can be refunded.
    pub round_timeout_secs: u32,
    pub crash_round_id: u64,
    pub colour_round_id: u64,
    pub total_bets: u64,
    pub total_wagered: u64,
    pub total_paid: u64,
    pub bump: u8,
    pub vault_bump: u8,
}

/// Provably-fair commitment. The operator commits `last_hash = sha256(s1)`;
/// seed `s_k` is valid iff `sha256(s_k) == last_hash`, after which
/// `last_hash = s_k`. Seeds are bound to bets/rounds by index at creation time.
#[account]
#[derive(InitSpace)]
pub struct SeedChain {
    pub stream: u8,
    pub chain_id: u32,
    pub last_hash: [u8; 32],
    /// Initial commitment of the current chain (published for verification).
    pub commit: [u8; 32],
    /// First global index covered by the current chain.
    pub start_index: u64,
    /// Number of seeds in the current chain.
    pub len: u64,
    /// Next index to hand out.
    pub next_index: u64,
    /// Number of seeds revealed so far (== index of the next seed to reveal).
    pub revealed_index: u64,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct PlayerState {
    pub owner: Pubkey,
    pub nonce: u64,
    pub bets: u64,
    pub wins: u64,
    pub wagered: u64,
    pub paid_out: u64,
    pub best_mult_x100: u64,
    /// Self-exclusion: no new bets before this unix time.
    pub excluded_until: i64,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct InstantBet {
    pub player: Pubkey,
    pub nonce: u64,
    pub game: u8,
    /// Dice: chance bps | Limbo: target x100 | Plinko: risk | Mines: mine count
    pub param_a: u32,
    /// Dice: 1 = roll over | Mines: picked tile bitmask
    pub param_b: u32,
    pub amount: u64,
    pub max_payout: u64,
    pub edge_bps: u16,
    pub client_seed: [u8; 32],
    pub seed_index: u64,
    pub placed_slot: u64,
    pub status: u8,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Round {
    pub game: u8,
    pub id: u64,
    pub seed_index: u64,
    pub status: u8,
    pub edge_bps: u16,
    pub open_ts: i64,
    pub lock_ts: i64,
    pub start_slot: u64,
    /// Crash: crash point x100 | Colour: number 0-9
    pub result: u64,
    pub server_seed: [u8; 32],
    pub bets: u32,
    pub settled: u32,
    pub pool: u64,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct RoundBet {
    pub player: Pubkey,
    pub round: Pubkey,
    pub nonce: u64,
    pub amount: u64,
    pub max_payout: u64,
    pub edge_bps: u16,
    /// Colour selection (see games.rs); 0 for crash.
    pub selection: u8,
    /// Crash auto cash-out target x100.
    pub auto_cashout_x100: u64,
    /// Crash manual cash-out multiplier x100 (0 = none).
    pub cashout_x100: u64,
    pub status: u8,
    pub bump: u8,
}
