use anchor_lang::prelude::*;

#[event]
pub struct InstantBetPlaced {
    pub bet: Pubkey,
    pub player: Pubkey,
    pub game: u8,
    pub amount: u64,
    pub param_a: u32,
    pub param_b: u32,
    pub seed_index: u64,
}

#[event]
pub struct InstantBetSettled {
    pub bet: Pubkey,
    pub player: Pubkey,
    pub game: u8,
    pub amount: u64,
    pub payout: u64,
    pub param_a: u32,
    pub param_b: u32,
    /// Dice: roll | Limbo: result x100 | Plinko: slot | Mines: mine bitmask
    pub outcome: u64,
    pub server_seed: [u8; 32],
    pub client_seed: [u8; 32],
    pub seed_index: u64,
    pub refunded: bool,
}

#[event]
pub struct RoundOpened {
    pub round: Pubkey,
    pub game: u8,
    pub id: u64,
    pub seed_index: u64,
    pub commit: [u8; 32],
    pub lock_ts: i64,
}

#[event]
pub struct CrashStarted {
    pub round: Pubkey,
    pub id: u64,
    pub start_slot: u64,
}

#[event]
pub struct RoundRevealed {
    pub round: Pubkey,
    pub game: u8,
    pub id: u64,
    pub result: u64,
    pub server_seed: [u8; 32],
}

#[event]
pub struct RoundBetPlaced {
    pub round_bet: Pubkey,
    pub round: Pubkey,
    pub player: Pubkey,
    pub game: u8,
    pub amount: u64,
    pub selection: u8,
    pub auto_cashout_x100: u64,
}

#[event]
pub struct CashedOut {
    pub round_bet: Pubkey,
    pub round: Pubkey,
    pub player: Pubkey,
    pub cashout_x100: u64,
}

#[event]
pub struct RoundBetSettled {
    pub round_bet: Pubkey,
    pub round: Pubkey,
    pub player: Pubkey,
    pub game: u8,
    pub amount: u64,
    pub payout: u64,
    pub refunded: bool,
}

#[event]
pub struct ChainCommitted {
    pub stream: u8,
    pub chain_id: u32,
    pub commit: [u8; 32],
    pub start_index: u64,
    pub len: u64,
}
