use anchor_lang::prelude::*;

#[error_code]
pub enum CasinoError {
    #[msg("Only the admin can do this")]
    NotAdmin,
    #[msg("Only the operator can do this")]
    NotOperator,
    #[msg("The house is paused")]
    Paused,
    #[msg("Invalid configuration value")]
    BadConfig,
    #[msg("Bet amount outside the allowed range")]
    BadAmount,
    #[msg("Invalid game parameters")]
    BadParams,
    #[msg("Potential payout exceeds the house limit")]
    PayoutTooLarge,
    #[msg("Vault cannot cover this bet right now")]
    InsufficientLiquidity,
    #[msg("Player is self-excluded")]
    SelfExcluded,
    #[msg("Server seed does not match the commitment")]
    BadSeed,
    #[msg("Seeds must be revealed in order")]
    OutOfOrder,
    #[msg("Seed chain exhausted; operator must commit a new chain")]
    ChainExhausted,
    #[msg("Chain still has unrevealed seeds")]
    ChainBusy,
    #[msg("Bet is not pending")]
    NotPending,
    #[msg("Too early")]
    TooEarly,
    #[msg("Round is not in the right state")]
    BadRoundState,
    #[msg("Betting for this round is closed")]
    BettingClosed,
    #[msg("Wrong game for this instruction")]
    WrongGame,
    #[msg("Round still has unsettled bets")]
    RoundHasBets,
    #[msg("Arithmetic overflow")]
    Overflow,
}
