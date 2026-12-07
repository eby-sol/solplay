//! SolPlay — a provably-fair multi-game program for Solana DEVNET.
//!
//! Games: Dice, Limbo, Plinko, Mines (instant) and Crash, Colour (rounds).
//! Randomness comes from operator-committed sha256 hash chains, so the house
//! cannot change an outcome after a bet is placed and anyone can verify it.

use anchor_lang::prelude::*;

pub mod errors;
pub mod events;
pub mod games;
pub mod helpers;
pub mod instructions;
pub mod state;

pub use instructions::*;

declare_id!("CeRXXJKFR4CCQtLXiG39hnNh3HQ9NuxKjGYprxeFT3qH");

#[program]
pub mod solplay {
    use super::*;

    // ---- admin
    pub fn initialize(ctx: Context<Initialize>, cfg: HouseConfig, initial_funding: u64) -> Result<()> {
        admin::initialize_handler(ctx, cfg, initial_funding)
    }

    pub fn update_config(ctx: Context<UpdateConfig>, cfg: HouseConfig, new_admin: Option<Pubkey>) -> Result<()> {
        admin::update_config_handler(ctx, cfg, new_admin)
    }

    pub fn fund_vault(ctx: Context<FundVault>, amount: u64) -> Result<()> {
        admin::fund_vault_handler(ctx, amount)
    }

    pub fn withdraw_vault(ctx: Context<WithdrawVault>, amount: u64) -> Result<()> {
        admin::withdraw_vault_handler(ctx, amount)
    }

    pub fn init_chain(ctx: Context<InitChain>, stream: u8) -> Result<()> {
        admin::init_chain_handler(ctx, stream)
    }

    pub fn commit_chain(ctx: Context<CommitChain>, commit: [u8; 32], len: u64) -> Result<()> {
        admin::commit_chain_handler(ctx, commit, len)
    }

    // ---- player
    pub fn init_player(ctx: Context<InitPlayer>) -> Result<()> {
        player::init_player_handler(ctx)
    }

    pub fn self_exclude(ctx: Context<SelfExclude>, seconds: u32) -> Result<()> {
        player::self_exclude_handler(ctx, seconds)
    }

    // ---- instant games
    pub fn place_instant_bet(
        ctx: Context<PlaceInstantBet>,
        game: u8,
        param_a: u32,
        param_b: u32,
        amount: u64,
        client_seed: [u8; 32],
    ) -> Result<()> {
        instant::place_instant_bet_handler(ctx, game, param_a, param_b, amount, client_seed)
    }

    pub fn settle_instant_bet(ctx: Context<SettleInstantBet>, server_seed: [u8; 32]) -> Result<()> {
        instant::settle_instant_bet_handler(ctx, server_seed)
    }

    pub fn refund_instant_bet(ctx: Context<RefundInstantBet>) -> Result<()> {
        instant::refund_instant_bet_handler(ctx)
    }

    // ---- round games
    pub fn open_round(ctx: Context<OpenRound>, game: u8, id: u64) -> Result<()> {
        rounds::open_round_handler(ctx, game, id)
    }

    pub fn place_round_bet(
        ctx: Context<PlaceRoundBet>,
        selection: u8,
        auto_cashout_x100: u64,
        amount: u64,
    ) -> Result<()> {
        rounds::place_round_bet_handler(ctx, selection, auto_cashout_x100, amount)
    }

    pub fn start_crash(ctx: Context<StartCrash>) -> Result<()> {
        rounds::start_crash_handler(ctx)
    }

    pub fn cash_out(ctx: Context<CashOut>) -> Result<()> {
        rounds::cash_out_handler(ctx)
    }

    pub fn reveal_round(ctx: Context<RevealRound>, server_seed: [u8; 32]) -> Result<()> {
        rounds::reveal_round_handler(ctx, server_seed)
    }

    pub fn settle_round_bet(ctx: Context<SettleRoundBet>) -> Result<()> {
        rounds::settle_round_bet_handler(ctx)
    }

    pub fn refund_round_bet(ctx: Context<RefundRoundBet>) -> Result<()> {
        rounds::refund_round_bet_handler(ctx)
    }

    pub fn close_round(ctx: Context<CloseRound>) -> Result<()> {
        rounds::close_round_handler(ctx)
    }
}
