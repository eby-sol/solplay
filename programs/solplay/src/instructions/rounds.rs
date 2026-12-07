//! Shared-round games: Crash and Colour prediction.
//!
//! Colour: open_round -> bets until lock_ts -> reveal_round -> settle_round_bet*
//! Crash:  open_round -> bets until lock_ts -> start_crash -> cash_out* ->
//!         reveal_round (only once the curve has passed the crash point) -> settle_round_bet*

use anchor_lang::prelude::*;

use crate::errors::CasinoError;
use crate::events::*;
use crate::games::*;
use crate::helpers::*;
use crate::state::*;

// ------------------------------------------------------------- open

#[derive(Accounts)]
#[instruction(game: u8, id: u64)]
pub struct OpenRound<'info> {
    #[account(mut)]
    pub operator: Signer<'info>,
    #[account(mut, seeds = [HOUSE_SEED], bump = house.bump, has_one = operator @ CasinoError::NotOperator)]
    pub house: Account<'info, House>,
    #[account(mut, seeds = [CHAIN_SEED, &chain.stream.to_le_bytes()], bump = chain.bump)]
    pub chain: Account<'info, SeedChain>,
    #[account(
        init,
        payer = operator,
        space = 8 + Round::INIT_SPACE,
        seeds = [ROUND_SEED, &game.to_le_bytes(), &id.to_le_bytes()],
        bump
    )]
    pub round: Account<'info, Round>,
    pub system_program: Program<'info, System>,
}

pub fn open_round_handler(ctx: Context<OpenRound>, game: u8, id: u64) -> Result<()> {
    let house = &mut ctx.accounts.house;
    require!(!house.paused, CasinoError::Paused);
    require!(ctx.accounts.chain.stream == stream_for_game(game)?, CasinoError::WrongGame);
    let (expected, betting_secs) = if game == GAME_CRASH {
        (house.crash_round_id + 1, house.crash_betting_secs)
    } else {
        (house.colour_round_id + 1, house.colour_betting_secs)
    };
    require!(id == expected, CasinoError::BadParams);
    if game == GAME_CRASH {
        house.crash_round_id = id;
    } else {
        house.colour_round_id = id;
    }

    let seed_index = assign_seed(&mut ctx.accounts.chain)?;
    let now = Clock::get()?.unix_timestamp;
    let round = &mut ctx.accounts.round;
    round.game = game;
    round.id = id;
    round.seed_index = seed_index;
    round.status = ROUND_OPEN;
    round.edge_bps = house.edge_bps;
    round.open_ts = now;
    round.lock_ts = now + betting_secs as i64;
    round.bump = ctx.bumps.round;

    emit!(RoundOpened {
        round: round.key(),
        game,
        id,
        seed_index,
        commit: ctx.accounts.chain.last_hash,
        lock_ts: round.lock_ts,
    });
    Ok(())
}

// ------------------------------------------------------------- bet

#[derive(Accounts)]
pub struct PlaceRoundBet<'info> {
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
        mut,
        seeds = [ROUND_SEED, &round.game.to_le_bytes(), &round.id.to_le_bytes()],
        bump = round.bump
    )]
    pub round: Account<'info, Round>,
    #[account(
        init,
        payer = player,
        space = 8 + RoundBet::INIT_SPACE,
        seeds = [ROUND_BET_SEED, player.key().as_ref(), &player_state.nonce.to_le_bytes()],
        bump
    )]
    pub round_bet: Account<'info, RoundBet>,
    #[account(mut, seeds = [HOUSE_SEED], bump = house.bump)]
    pub house: Account<'info, House>,
    #[account(mut, seeds = [VAULT_SEED], bump = house.vault_bump)]
    pub vault: SystemAccount<'info>,
    pub system_program: Program<'info, System>,
}

pub fn place_round_bet_handler(
    ctx: Context<PlaceRoundBet>,
    selection: u8,
    auto_cashout_x100: u64,
    amount: u64,
) -> Result<()> {
    let house = &mut ctx.accounts.house;
    let ps = &mut ctx.accounts.player_state;
    let round = &mut ctx.accounts.round;
    check_bet_allowed(house, ps, amount)?;
    require!(round.status == ROUND_OPEN, CasinoError::BadRoundState);
    require!(Clock::get()?.unix_timestamp < round.lock_ts, CasinoError::BettingClosed);

    let edge = round.edge_bps as u64;
    let max_payout = match round.game {
        GAME_CRASH => {
            require!(
                (MIN_TARGET_X100..=MAX_MULT_X100).contains(&auto_cashout_x100) && selection == 0,
                CasinoError::BadParams
            );
            mult_payout(amount, auto_cashout_x100)
        }
        GAME_COLOUR => {
            require!(colour_selection_valid(selection) && auto_cashout_x100 == 0, CasinoError::BadParams);
            colour_payout(amount, selection, edge)
        }
        _ => return err!(CasinoError::WrongGame),
    };

    take_stake(
        &ctx.accounts.player.to_account_info(),
        &ctx.accounts.vault.to_account_info(),
        &ctx.accounts.system_program.to_account_info(),
        amount,
    )?;
    reserve(house, &ctx.accounts.vault.to_account_info(), max_payout)?;

    let rb = &mut ctx.accounts.round_bet;
    rb.player = ctx.accounts.player.key();
    rb.round = round.key();
    rb.nonce = ps.nonce;
    rb.amount = amount;
    rb.max_payout = max_payout;
    rb.edge_bps = round.edge_bps;
    rb.selection = selection;
    rb.auto_cashout_x100 = auto_cashout_x100;
    rb.status = STATUS_PENDING;
    rb.bump = ctx.bumps.round_bet;
    ps.nonce += 1;
    round.bets += 1;
    round.pool = round.pool.saturating_add(amount);

    emit!(RoundBetPlaced {
        round_bet: rb.key(),
        round: round.key(),
        player: rb.player,
        game: round.game,
        amount,
        selection,
        auto_cashout_x100,
    });
    Ok(())
}

// ------------------------------------------------------------- crash: start / cash out

#[derive(Accounts)]
pub struct StartCrash<'info> {
    pub operator: Signer<'info>,
    #[account(seeds = [HOUSE_SEED], bump = house.bump, has_one = operator @ CasinoError::NotOperator)]
    pub house: Account<'info, House>,
    #[account(
        mut,
        seeds = [ROUND_SEED, &round.game.to_le_bytes(), &round.id.to_le_bytes()],
        bump = round.bump
    )]
    pub round: Account<'info, Round>,
}

pub fn start_crash_handler(ctx: Context<StartCrash>) -> Result<()> {
    let round = &mut ctx.accounts.round;
    require!(round.game == GAME_CRASH, CasinoError::WrongGame);
    require!(round.status == ROUND_OPEN, CasinoError::BadRoundState);
    let clock = Clock::get()?;
    require!(clock.unix_timestamp >= round.lock_ts, CasinoError::TooEarly);
    round.status = ROUND_RUNNING;
    round.start_slot = clock.slot;
    emit!(CrashStarted { round: round.key(), id: round.id, start_slot: clock.slot });
    Ok(())
}

#[derive(Accounts)]
pub struct CashOut<'info> {
    pub player: Signer<'info>,
    #[account(
        mut,
        seeds = [ROUND_BET_SEED, player.key().as_ref(), &round_bet.nonce.to_le_bytes()],
        bump = round_bet.bump,
        constraint = round_bet.player == player.key()
    )]
    pub round_bet: Account<'info, RoundBet>,
    #[account(address = round_bet.round)]
    pub round: Account<'info, Round>,
}

/// Lock in the current multiplier. Whether it beat the crash is only known at reveal.
pub fn cash_out_handler(ctx: Context<CashOut>) -> Result<()> {
    let round = &ctx.accounts.round;
    let rb = &mut ctx.accounts.round_bet;
    require!(round.game == GAME_CRASH, CasinoError::WrongGame);
    require!(round.status == ROUND_RUNNING, CasinoError::BadRoundState);
    require!(rb.status == STATUS_PENDING && rb.cashout_x100 == 0, CasinoError::NotPending);
    let slot = Clock::get()?.slot;
    require!(slot > round.start_slot, CasinoError::TooEarly);
    let m = crash_multiplier_x100(slot - round.start_slot);
    // At or past the auto target the auto cash-out already applies.
    require!(m < rb.auto_cashout_x100, CasinoError::BadParams);
    rb.cashout_x100 = m;
    emit!(CashedOut {
        round_bet: rb.key(),
        round: round.key(),
        player: rb.player,
        cashout_x100: m,
    });
    Ok(())
}

// ------------------------------------------------------------- reveal

#[derive(Accounts)]
pub struct RevealRound<'info> {
    pub cranker: Signer<'info>,
    #[account(
        mut,
        seeds = [ROUND_SEED, &round.game.to_le_bytes(), &round.id.to_le_bytes()],
        bump = round.bump
    )]
    pub round: Account<'info, Round>,
    #[account(mut, seeds = [CHAIN_SEED, &chain.stream.to_le_bytes()], bump = chain.bump)]
    pub chain: Account<'info, SeedChain>,
}

pub fn reveal_round_handler(ctx: Context<RevealRound>, server_seed: [u8; 32]) -> Result<()> {
    let round = &mut ctx.accounts.round;
    require!(ctx.accounts.chain.stream == stream_for_game(round.game)?, CasinoError::WrongGame);
    let clock = Clock::get()?;
    let h = round_hash(&server_seed, &round.key().to_bytes());

    let result = match round.game {
        GAME_COLOUR => {
            require!(round.status == ROUND_OPEN, CasinoError::BadRoundState);
            require!(clock.unix_timestamp >= round.lock_ts, CasinoError::TooEarly);
            colour_number(&h)
        }
        GAME_CRASH => {
            require!(round.status == ROUND_RUNNING, CasinoError::BadRoundState);
            let crash = crash_point_x100(&h, round.edge_bps as u64);
            let elapsed = clock.slot.saturating_sub(round.start_slot);
            require!(crash_multiplier_x100(elapsed) >= crash, CasinoError::TooEarly);
            crash
        }
        _ => return err!(CasinoError::WrongGame),
    };
    reveal_seed(&mut ctx.accounts.chain, round.seed_index, &server_seed)?;

    round.result = result;
    round.server_seed = server_seed;
    round.status = ROUND_REVEALED;
    emit!(RoundRevealed {
        round: round.key(),
        game: round.game,
        id: round.id,
        result,
        server_seed,
    });
    Ok(())
}

// ------------------------------------------------------------- settle / refund

#[derive(Accounts)]
pub struct SettleRoundBet<'info> {
    pub cranker: Signer<'info>,
    #[account(
        mut,
        close = player,
        seeds = [ROUND_BET_SEED, round_bet.player.as_ref(), &round_bet.nonce.to_le_bytes()],
        bump = round_bet.bump
    )]
    pub round_bet: Account<'info, RoundBet>,
    #[account(mut, address = round_bet.round)]
    pub round: Account<'info, Round>,
    #[account(mut, address = round_bet.player)]
    pub player: SystemAccount<'info>,
    #[account(mut, seeds = [PLAYER_SEED, round_bet.player.as_ref()], bump = player_state.bump)]
    pub player_state: Account<'info, PlayerState>,
    #[account(mut, seeds = [HOUSE_SEED], bump = house.bump)]
    pub house: Account<'info, House>,
    #[account(mut, seeds = [VAULT_SEED], bump = house.vault_bump)]
    pub vault: SystemAccount<'info>,
    pub system_program: Program<'info, System>,
}

pub fn round_bet_payout(round: &Round, rb: &RoundBet) -> u64 {
    match round.game {
        GAME_CRASH => {
            let target = if rb.cashout_x100 > 0 { rb.cashout_x100 } else { rb.auto_cashout_x100 };
            if round.result >= target {
                mult_payout(rb.amount, target)
            } else {
                0
            }
        }
        GAME_COLOUR => {
            if colour_wins(rb.selection, round.result) {
                colour_payout(rb.amount, rb.selection, rb.edge_bps as u64)
            } else {
                0
            }
        }
        _ => 0,
    }
}

pub fn settle_round_bet_handler(ctx: Context<SettleRoundBet>) -> Result<()> {
    let rb = &ctx.accounts.round_bet;
    let round = &mut ctx.accounts.round;
    let refunded = rb.status == STATUS_REFUNDED;
    let mut payout = 0;
    if !refunded {
        require!(round.status == ROUND_REVEALED, CasinoError::BadRoundState);
        payout = round_bet_payout(round, rb);
        let house = &mut ctx.accounts.house;
        release(house, rb.max_payout);
        record_result(house, &mut ctx.accounts.player_state, rb.amount, payout);
        pay_from_vault(
            &ctx.accounts.vault.to_account_info(),
            &ctx.accounts.player.to_account_info(),
            &ctx.accounts.system_program.to_account_info(),
            house.vault_bump,
            payout,
        )?;
    }
    round.settled += 1;
    emit!(RoundBetSettled {
        round_bet: rb.key(),
        round: round.key(),
        player: rb.player,
        game: round.game,
        amount: rb.amount,
        payout,
        refunded,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct RefundRoundBet<'info> {
    #[account(mut)]
    pub player: Signer<'info>,
    #[account(
        mut,
        seeds = [ROUND_BET_SEED, player.key().as_ref(), &round_bet.nonce.to_le_bytes()],
        bump = round_bet.bump,
        constraint = round_bet.player == player.key()
    )]
    pub round_bet: Account<'info, RoundBet>,
    #[account(address = round_bet.round)]
    pub round: Account<'info, Round>,
    #[account(mut, seeds = [HOUSE_SEED], bump = house.bump)]
    pub house: Account<'info, House>,
    #[account(mut, seeds = [VAULT_SEED], bump = house.vault_bump)]
    pub vault: SystemAccount<'info>,
    pub system_program: Program<'info, System>,
}

/// Stake back if the round was never revealed within the timeout.
pub fn refund_round_bet_handler(ctx: Context<RefundRoundBet>) -> Result<()> {
    let rb = &mut ctx.accounts.round_bet;
    let round = &ctx.accounts.round;
    let house = &mut ctx.accounts.house;
    require!(rb.status == STATUS_PENDING, CasinoError::NotPending);
    require!(round.status != ROUND_REVEALED, CasinoError::BadRoundState);
    let now = Clock::get()?.unix_timestamp;
    require!(now > round.lock_ts + house.round_timeout_secs as i64, CasinoError::TooEarly);
    rb.status = STATUS_REFUNDED;
    release(house, rb.max_payout);
    pay_from_vault(
        &ctx.accounts.vault.to_account_info(),
        &ctx.accounts.player.to_account_info(),
        &ctx.accounts.system_program.to_account_info(),
        house.vault_bump,
        rb.amount,
    )
}

#[derive(Accounts)]
pub struct CloseRound<'info> {
    #[account(mut)]
    pub operator: Signer<'info>,
    #[account(seeds = [HOUSE_SEED], bump = house.bump, has_one = operator @ CasinoError::NotOperator)]
    pub house: Account<'info, House>,
    #[account(
        mut,
        close = operator,
        seeds = [ROUND_SEED, &round.game.to_le_bytes(), &round.id.to_le_bytes()],
        bump = round.bump
    )]
    pub round: Account<'info, Round>,
}

pub fn close_round_handler(ctx: Context<CloseRound>) -> Result<()> {
    let round = &ctx.accounts.round;
    require!(round.status == ROUND_REVEALED, CasinoError::BadRoundState);
    require!(round.settled >= round.bets, CasinoError::RoundHasBets);
    Ok(())
}
