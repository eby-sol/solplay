//! Single-transaction games: Dice, Limbo, Plinko, Mines.
//! Flow: player `place_instant_bet` -> house reveals seed in `settle_instant_bet`.

use anchor_lang::prelude::*;

use crate::errors::CasinoError;
use crate::events::*;
use crate::games::*;
use crate::helpers::*;
use crate::state::*;

/// Validates params and returns the maximum possible payout.
pub fn instant_max_payout(game: u8, a: u32, b: u32, amount: u64, edge_bps: u64) -> Result<u64> {
    match game {
        GAME_DICE => {
            let chance = a as u64;
            require!(
                (DICE_MIN_CHANCE_BPS..=DICE_MAX_CHANCE_BPS).contains(&chance) && b <= 1,
                CasinoError::BadParams
            );
            Ok(dice_payout(amount, chance, edge_bps))
        }
        GAME_LIMBO => {
            let target = a as u64;
            require!((MIN_TARGET_X100..=MAX_MULT_X100).contains(&target), CasinoError::BadParams);
            Ok(mult_payout(amount, target))
        }
        GAME_PLINKO => {
            require!(a <= 2, CasinoError::BadParams);
            Ok(mult_payout(amount, plinko_max_mult_x100(a as usize)))
        }
        GAME_MINES => {
            let picks = b.count_ones();
            require!(
                (1..MINES_TILES).contains(&a)
                    && b < (1 << MINES_TILES)
                    && picks >= 1
                    && picks <= MINES_TILES - a,
                CasinoError::BadParams
            );
            Ok(mines_payout(amount, a, picks, edge_bps))
        }
        _ => err!(CasinoError::WrongGame),
    }
}

/// Returns (outcome, payout).
pub fn instant_outcome(bet: &InstantBet, h: &[u8; 32]) -> (u64, u64) {
    let edge = bet.edge_bps as u64;
    match bet.game {
        GAME_DICE => {
            let roll = dice_roll(h);
            let win = dice_wins(roll, bet.param_a as u64, bet.param_b == 1);
            (roll, if win { dice_payout(bet.amount, bet.param_a as u64, edge) } else { 0 })
        }
        GAME_LIMBO => {
            let res = crash_point_x100(h, edge);
            let target = bet.param_a as u64;
            (res, if res >= target { mult_payout(bet.amount, target) } else { 0 })
        }
        GAME_PLINKO => {
            let slot = plinko_slot(h);
            let mult = PLINKO_TABLES[bet.param_a as usize][slot as usize];
            (slot as u64, mult_payout(bet.amount, mult))
        }
        GAME_MINES => {
            let layout = mines_layout(h, bet.param_a);
            let win = layout & bet.param_b == 0;
            let payout = if win {
                mines_payout(bet.amount, bet.param_a, bet.param_b.count_ones(), edge)
            } else {
                0
            };
            (layout as u64, payout)
        }
        _ => (0, 0),
    }
}

// ------------------------------------------------------------- place

#[derive(Accounts)]
pub struct PlaceInstantBet<'info> {
    #[account(mut)]
    pub player: Signer<'info>,
    #[account(
        mut,
        seeds = [PLAYER_SEED, player.key().as_ref()],
        bump = player_state.bump,
        constraint = player_state.owner == player.key()
    )]
    pub player_state: Account<'info, PlayerState>,
    #[account(
        init,
        payer = player,
        space = 8 + InstantBet::INIT_SPACE,
        seeds = [BET_SEED, player.key().as_ref(), &player_state.nonce.to_le_bytes()],
        bump
    )]
    pub bet: Account<'info, InstantBet>,
    #[account(mut, seeds = [HOUSE_SEED], bump = house.bump)]
    pub house: Account<'info, House>,
    #[account(mut, seeds = [CHAIN_SEED, &[STREAM_INSTANT]], bump = chain.bump)]
    pub chain: Account<'info, SeedChain>,
    #[account(mut, seeds = [VAULT_SEED], bump = house.vault_bump)]
    pub vault: SystemAccount<'info>,
    pub system_program: Program<'info, System>,
}

pub fn place_instant_bet_handler(
    ctx: Context<PlaceInstantBet>,
    game: u8,
    param_a: u32,
    param_b: u32,
    amount: u64,
    client_seed: [u8; 32],
) -> Result<()> {
    let house = &mut ctx.accounts.house;
    let ps = &mut ctx.accounts.player_state;
    check_bet_allowed(house, ps, amount)?;
    let edge = house.edge_bps as u64;
    let max_payout = instant_max_payout(game, param_a, param_b, amount, edge)?;

    take_stake(
        &ctx.accounts.player.to_account_info(),
        &ctx.accounts.vault.to_account_info(),
        &ctx.accounts.system_program.to_account_info(),
        amount,
    )?;
    reserve(house, &ctx.accounts.vault.to_account_info(), max_payout)?;
    let seed_index = assign_seed(&mut ctx.accounts.chain)?;

    let bet = &mut ctx.accounts.bet;
    bet.player = ctx.accounts.player.key();
    bet.nonce = ps.nonce;
    bet.game = game;
    bet.param_a = param_a;
    bet.param_b = param_b;
    bet.amount = amount;
    bet.max_payout = max_payout;
    bet.edge_bps = house.edge_bps;
    bet.client_seed = client_seed;
    bet.seed_index = seed_index;
    bet.placed_slot = Clock::get()?.slot;
    bet.status = STATUS_PENDING;
    bet.bump = ctx.bumps.bet;
    ps.nonce += 1;

    emit!(InstantBetPlaced {
        bet: bet.key(),
        player: bet.player,
        game,
        amount,
        param_a,
        param_b,
        seed_index,
    });
    Ok(())
}

// ------------------------------------------------------------- settle

#[derive(Accounts)]
pub struct SettleInstantBet<'info> {
    /// Anyone holding the seed can settle; normally the house service.
    pub cranker: Signer<'info>,
    #[account(
        mut,
        close = player,
        seeds = [BET_SEED, bet.player.as_ref(), &bet.nonce.to_le_bytes()],
        bump = bet.bump
    )]
    pub bet: Account<'info, InstantBet>,
    #[account(mut, address = bet.player)]
    pub player: SystemAccount<'info>,
    #[account(mut, seeds = [PLAYER_SEED, bet.player.as_ref()], bump = player_state.bump)]
    pub player_state: Account<'info, PlayerState>,
    #[account(mut, seeds = [HOUSE_SEED], bump = house.bump)]
    pub house: Account<'info, House>,
    #[account(mut, seeds = [CHAIN_SEED, &[STREAM_INSTANT]], bump = chain.bump)]
    pub chain: Account<'info, SeedChain>,
    #[account(mut, seeds = [VAULT_SEED], bump = house.vault_bump)]
    pub vault: SystemAccount<'info>,
    pub system_program: Program<'info, System>,
}

pub fn settle_instant_bet_handler(ctx: Context<SettleInstantBet>, server_seed: [u8; 32]) -> Result<()> {
    let bet = &ctx.accounts.bet;
    reveal_seed(&mut ctx.accounts.chain, bet.seed_index, &server_seed)?;

    let refunded = bet.status == STATUS_REFUNDED;
    let (outcome, payout) = if refunded {
        (0, 0)
    } else {
        let h = instant_hash(&server_seed, &bet.client_seed, &bet.key().to_bytes());
        instant_outcome(bet, &h)
    };

    if !refunded {
        let house = &mut ctx.accounts.house;
        release(house, bet.max_payout);
        record_result(house, &mut ctx.accounts.player_state, bet.amount, payout);
        pay_from_vault(
            &ctx.accounts.vault.to_account_info(),
            &ctx.accounts.player.to_account_info(),
            &ctx.accounts.system_program.to_account_info(),
            house.vault_bump,
            payout,
        )?;
    }

    emit!(InstantBetSettled {
        bet: bet.key(),
        player: bet.player,
        game: bet.game,
        amount: bet.amount,
        payout,
        param_a: bet.param_a,
        param_b: bet.param_b,
        outcome,
        server_seed,
        client_seed: bet.client_seed,
        seed_index: bet.seed_index,
        refunded,
    });
    Ok(())
}

// ------------------------------------------------------------- refund

#[derive(Accounts)]
pub struct RefundInstantBet<'info> {
    #[account(mut)]
    pub player: Signer<'info>,
    #[account(
        mut,
        seeds = [BET_SEED, player.key().as_ref(), &bet.nonce.to_le_bytes()],
        bump = bet.bump,
        constraint = bet.player == player.key()
    )]
    pub bet: Account<'info, InstantBet>,
    #[account(mut, seeds = [HOUSE_SEED], bump = house.bump)]
    pub house: Account<'info, House>,
    #[account(mut, seeds = [VAULT_SEED], bump = house.vault_bump)]
    pub vault: SystemAccount<'info>,
    pub system_program: Program<'info, System>,
}

/// If the house never reveals, the player gets the stake back. The bet account
/// stays open until the seed is eventually revealed (keeps the chain in order).
pub fn refund_instant_bet_handler(ctx: Context<RefundInstantBet>) -> Result<()> {
    let bet = &mut ctx.accounts.bet;
    require!(bet.status == STATUS_PENDING, CasinoError::NotPending);
    let house = &mut ctx.accounts.house;
    let slot = Clock::get()?.slot;
    require!(slot > bet.placed_slot + house.bet_timeout_slots, CasinoError::TooEarly);
    bet.status = STATUS_REFUNDED;
    release(house, bet.max_payout);
    pay_from_vault(
        &ctx.accounts.vault.to_account_info(),
        &ctx.accounts.player.to_account_info(),
        &ctx.accounts.system_program.to_account_info(),
        house.vault_bump,
        bet.amount,
    )
}
