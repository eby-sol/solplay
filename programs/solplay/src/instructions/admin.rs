use anchor_lang::prelude::*;

use crate::errors::CasinoError;
use crate::events::*;
use crate::helpers::*;
use crate::state::*;

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct HouseConfig {
    pub operator: Pubkey,
    pub edge_bps: u16,
    pub max_payout_bps: u16,
    pub min_bet: u64,
    pub max_bet: u64,
    pub crash_betting_secs: u32,
    pub colour_betting_secs: u32,
    pub bet_timeout_slots: u64,
    pub round_timeout_secs: u32,
    pub paused: bool,
}

fn apply_config(house: &mut House, cfg: &HouseConfig) -> Result<()> {
    require!(cfg.edge_bps <= 500, CasinoError::BadConfig); // <= 5%
    require!(cfg.max_payout_bps > 0 && cfg.max_payout_bps <= 2_500, CasinoError::BadConfig);
    require!(cfg.min_bet > 0 && cfg.min_bet <= cfg.max_bet, CasinoError::BadConfig);
    require!(cfg.crash_betting_secs >= 3 && cfg.colour_betting_secs >= 5, CasinoError::BadConfig);
    require!(cfg.bet_timeout_slots >= 150 && cfg.round_timeout_secs >= 120, CasinoError::BadConfig);
    house.operator = cfg.operator;
    house.edge_bps = cfg.edge_bps;
    house.max_payout_bps = cfg.max_payout_bps;
    house.min_bet = cfg.min_bet;
    house.max_bet = cfg.max_bet;
    house.crash_betting_secs = cfg.crash_betting_secs;
    house.colour_betting_secs = cfg.colour_betting_secs;
    house.bet_timeout_slots = cfg.bet_timeout_slots;
    house.round_timeout_secs = cfg.round_timeout_secs;
    house.paused = cfg.paused;
    Ok(())
}

// ------------------------------------------------------------- initialize

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = 8 + House::INIT_SPACE, seeds = [HOUSE_SEED], bump)]
    pub house: Account<'info, House>,
    #[account(mut, seeds = [VAULT_SEED], bump)]
    pub vault: SystemAccount<'info>,
    pub system_program: Program<'info, System>,
}

pub fn initialize_handler(ctx: Context<Initialize>, cfg: HouseConfig, initial_funding: u64) -> Result<()> {
    let house = &mut ctx.accounts.house;
    house.admin = ctx.accounts.admin.key();
    house.bump = ctx.bumps.house;
    house.vault_bump = ctx.bumps.vault;
    apply_config(house, &cfg)?;
    require!(
        initial_funding >= Rent::get()?.minimum_balance(0),
        CasinoError::BadConfig
    );
    take_stake(
        &ctx.accounts.admin.to_account_info(),
        &ctx.accounts.vault.to_account_info(),
        &ctx.accounts.system_program.to_account_info(),
        initial_funding,
    )
}

// ------------------------------------------------------------- config

#[derive(Accounts)]
pub struct UpdateConfig<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [HOUSE_SEED], bump = house.bump, has_one = admin @ CasinoError::NotAdmin)]
    pub house: Account<'info, House>,
}

pub fn update_config_handler(ctx: Context<UpdateConfig>, cfg: HouseConfig, new_admin: Option<Pubkey>) -> Result<()> {
    let house = &mut ctx.accounts.house;
    apply_config(house, &cfg)?;
    if let Some(a) = new_admin {
        house.admin = a;
    }
    Ok(())
}

// ------------------------------------------------------------- vault

#[derive(Accounts)]
pub struct FundVault<'info> {
    #[account(mut)]
    pub funder: Signer<'info>,
    #[account(seeds = [HOUSE_SEED], bump = house.bump)]
    pub house: Account<'info, House>,
    #[account(mut, seeds = [VAULT_SEED], bump = house.vault_bump)]
    pub vault: SystemAccount<'info>,
    pub system_program: Program<'info, System>,
}

pub fn fund_vault_handler(ctx: Context<FundVault>, amount: u64) -> Result<()> {
    take_stake(
        &ctx.accounts.funder.to_account_info(),
        &ctx.accounts.vault.to_account_info(),
        &ctx.accounts.system_program.to_account_info(),
        amount,
    )
}

#[derive(Accounts)]
pub struct WithdrawVault<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [HOUSE_SEED], bump = house.bump, has_one = admin @ CasinoError::NotAdmin)]
    pub house: Account<'info, House>,
    #[account(mut, seeds = [VAULT_SEED], bump = house.vault_bump)]
    pub vault: SystemAccount<'info>,
    pub system_program: Program<'info, System>,
}

pub fn withdraw_vault_handler(ctx: Context<WithdrawVault>, amount: u64) -> Result<()> {
    let free = vault_free(&ctx.accounts.vault.to_account_info())?;
    require!(
        free.saturating_sub(amount) >= ctx.accounts.house.reserved && amount <= free,
        CasinoError::InsufficientLiquidity
    );
    pay_from_vault(
        &ctx.accounts.vault.to_account_info(),
        &ctx.accounts.admin.to_account_info(),
        &ctx.accounts.system_program.to_account_info(),
        ctx.accounts.house.vault_bump,
        amount,
    )
}

// ------------------------------------------------------------- seed chains

#[derive(Accounts)]
#[instruction(stream: u8)]
pub struct InitChain<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [HOUSE_SEED], bump = house.bump, has_one = admin @ CasinoError::NotAdmin)]
    pub house: Account<'info, House>,
    #[account(
        init,
        payer = admin,
        space = 8 + SeedChain::INIT_SPACE,
        seeds = [CHAIN_SEED, &stream.to_le_bytes()],
        bump
    )]
    pub chain: Account<'info, SeedChain>,
    pub system_program: Program<'info, System>,
}

pub fn init_chain_handler(ctx: Context<InitChain>, stream: u8) -> Result<()> {
    require!(stream <= STREAM_COLOUR, CasinoError::BadParams);
    let chain = &mut ctx.accounts.chain;
    chain.stream = stream;
    chain.bump = ctx.bumps.chain;
    Ok(())
}

#[derive(Accounts)]
pub struct CommitChain<'info> {
    pub operator: Signer<'info>,
    #[account(seeds = [HOUSE_SEED], bump = house.bump, has_one = operator @ CasinoError::NotOperator)]
    pub house: Account<'info, House>,
    #[account(mut, seeds = [CHAIN_SEED, &chain.stream.to_le_bytes()], bump = chain.bump)]
    pub chain: Account<'info, SeedChain>,
}

pub fn commit_chain_handler(ctx: Context<CommitChain>, commit: [u8; 32], len: u64) -> Result<()> {
    let chain = &mut ctx.accounts.chain;
    require!(chain.revealed_index == chain.next_index, CasinoError::ChainBusy);
    require!(len > 0, CasinoError::BadParams);
    chain.chain_id += 1;
    chain.commit = commit;
    chain.last_hash = commit;
    chain.start_index = chain.next_index;
    chain.len = len;
    emit!(ChainCommitted {
        stream: chain.stream,
        chain_id: chain.chain_id,
        commit,
        start_index: chain.start_index,
        len,
    });
    Ok(())
}
