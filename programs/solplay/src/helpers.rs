use anchor_lang::prelude::*;
use anchor_lang::system_program::{transfer, Transfer};

use crate::errors::CasinoError;
use crate::games::{seed_matches_commit, BPS};
use crate::state::*;

/// Vault lamports above its rent-exempt minimum.
pub fn vault_free(vault: &AccountInfo) -> Result<u64> {
    let min = Rent::get()?.minimum_balance(0);
    Ok(vault.lamports().saturating_sub(min))
}

/// Reserve `max_payout` against the vault. Call after the stake is deposited.
pub fn reserve(house: &mut House, vault: &AccountInfo, max_payout: u64) -> Result<()> {
    let free = vault_free(vault)?;
    let unreserved = free.checked_sub(house.reserved).ok_or(CasinoError::InsufficientLiquidity)?;
    require!(
        (max_payout as u128) * (BPS as u128) <= (unreserved as u128) * (house.max_payout_bps as u128),
        CasinoError::PayoutTooLarge
    );
    house.reserved = house.reserved.checked_add(max_payout).ok_or(CasinoError::Overflow)?;
    Ok(())
}

pub fn release(house: &mut House, max_payout: u64) {
    house.reserved = house.reserved.saturating_sub(max_payout);
}

pub fn take_stake<'info>(
    player: &AccountInfo<'info>,
    vault: &AccountInfo<'info>,
    system_program: &AccountInfo<'info>,
    amount: u64,
) -> Result<()> {
    transfer(
        CpiContext::new(
            system_program.clone(),
            Transfer { from: player.clone(), to: vault.clone() },
        ),
        amount,
    )
}

pub fn pay_from_vault<'info>(
    vault: &AccountInfo<'info>,
    to: &AccountInfo<'info>,
    system_program: &AccountInfo<'info>,
    vault_bump: u8,
    amount: u64,
) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }
    let seeds: &[&[u8]] = &[VAULT_SEED, &[vault_bump]];
    transfer(
        CpiContext::new_with_signer(
            system_program.clone(),
            Transfer { from: vault.clone(), to: to.clone() },
            &[seeds],
        ),
        amount,
    )
}

pub fn check_bet_allowed(house: &House, player_state: &PlayerState, amount: u64) -> Result<()> {
    require!(!house.paused, CasinoError::Paused);
    require!(amount >= house.min_bet && amount <= house.max_bet, CasinoError::BadAmount);
    let now = Clock::get()?.unix_timestamp;
    require!(now >= player_state.excluded_until, CasinoError::SelfExcluded);
    Ok(())
}

/// Hand out the next seed index of a chain.
pub fn assign_seed(chain: &mut SeedChain) -> Result<u64> {
    require!(
        chain.next_index < chain.start_index.saturating_add(chain.len),
        CasinoError::ChainExhausted
    );
    let idx = chain.next_index;
    chain.next_index += 1;
    Ok(idx)
}

/// Verify and consume the seed bound to `index`.
pub fn reveal_seed(chain: &mut SeedChain, index: u64, seed: &[u8; 32]) -> Result<()> {
    require!(chain.revealed_index == index, CasinoError::OutOfOrder);
    require!(seed_matches_commit(seed, &chain.last_hash), CasinoError::BadSeed);
    chain.last_hash = *seed;
    chain.revealed_index += 1;
    Ok(())
}

pub fn stream_for_game(game: u8) -> Result<u8> {
    match game {
        GAME_CRASH => Ok(STREAM_CRASH),
        GAME_COLOUR => Ok(STREAM_COLOUR),
        _ => err!(CasinoError::WrongGame),
    }
}

pub fn record_result(
    house: &mut House,
    player_state: &mut PlayerState,
    amount: u64,
    payout: u64,
) {
    house.total_bets += 1;
    house.total_wagered = house.total_wagered.saturating_add(amount);
    house.total_paid = house.total_paid.saturating_add(payout);
    player_state.bets += 1;
    player_state.wagered = player_state.wagered.saturating_add(amount);
    player_state.paid_out = player_state.paid_out.saturating_add(payout);
    if payout > amount {
        player_state.wins += 1;
    }
    if amount > 0 {
        let mult = (payout as u128 * 100 / amount as u128) as u64;
        if mult > player_state.best_mult_x100 {
            player_state.best_mult_x100 = mult;
        }
    }
}
