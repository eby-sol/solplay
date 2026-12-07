use anchor_lang::prelude::*;

use crate::errors::CasinoError;
use crate::state::*;

#[derive(Accounts)]
pub struct InitPlayer<'info> {
    #[account(mut)]
    pub player: Signer<'info>,
    #[account(
        init,
        payer = player,
        space = 8 + PlayerState::INIT_SPACE,
        seeds = [PLAYER_SEED, player.key().as_ref()],
        bump
    )]
    pub player_state: Account<'info, PlayerState>,
    pub system_program: Program<'info, System>,
}

pub fn init_player_handler(ctx: Context<InitPlayer>) -> Result<()> {
    let ps = &mut ctx.accounts.player_state;
    ps.owner = ctx.accounts.player.key();
    ps.bump = ctx.bumps.player_state;
    Ok(())
}

#[derive(Accounts)]
pub struct SelfExclude<'info> {
    pub player: Signer<'info>,
    #[account(
        mut,
        seeds = [PLAYER_SEED, player.key().as_ref()],
        bump = player_state.bump,
        constraint = player_state.owner == player.key()
    )]
    pub player_state: Account<'info, PlayerState>,
}

/// Block yourself from placing bets for `seconds`. Can only be extended, never shortened.
pub fn self_exclude_handler(ctx: Context<SelfExclude>, seconds: u32) -> Result<()> {
    require!(seconds > 0, CasinoError::BadParams);
    let now = Clock::get()?.unix_timestamp;
    let until = now + seconds as i64;
    let ps = &mut ctx.accounts.player_state;
    if until > ps.excluded_until {
        ps.excluded_until = until;
    }
    Ok(())
}
