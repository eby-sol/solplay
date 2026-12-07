//! End-to-end tests: every instruction runs through the Solana runtime
//! (solana-program-test, program executed natively).
//! Run: cargo test --release --test integration

use anchor_lang::{AccountDeserialize, InstructionData, ToAccountMetas};
use solana_program_test::{processor, ProgramTest, ProgramTestContext};
use solana_sdk::{
    account_info::AccountInfo,
    clock::Clock,
    entrypoint::ProgramResult,
    instruction::Instruction,
    pubkey::Pubkey,
    signature::{Keypair, Signer},
    system_instruction, system_program,
    transaction::Transaction,
};
use solplay::games::*;
use solplay::state::*;

const SOL: u64 = 1_000_000_000;

fn process(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let accounts = Box::leak(accounts.to_vec().into_boxed_slice());
    solplay::entry(program_id, accounts, data)
}

// ------------------------------------------------------------------ helpers

fn pda(seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &solplay::ID).0
}
fn house_pk() -> Pubkey { pda(&[HOUSE_SEED]) }
fn vault_pk() -> Pubkey { pda(&[VAULT_SEED]) }
fn chain_pk(s: u8) -> Pubkey { pda(&[CHAIN_SEED, &[s]]) }
fn player_pk(o: &Pubkey) -> Pubkey { pda(&[PLAYER_SEED, o.as_ref()]) }
fn bet_pk(o: &Pubkey, n: u64) -> Pubkey { pda(&[BET_SEED, o.as_ref(), &n.to_le_bytes()]) }
fn round_pk(g: u8, id: u64) -> Pubkey { pda(&[ROUND_SEED, &[g], &id.to_le_bytes()]) }
fn rbet_pk(o: &Pubkey, n: u64) -> Pubkey { pda(&[ROUND_BET_SEED, o.as_ref(), &n.to_le_bytes()]) }

fn sha(b: &[u8; 32]) -> [u8; 32] {
    solana_sdk::hash::hashv(&[b]).to_bytes()
}

/// Secret hash chain, same construction as house/src/chains.ts.
struct Chain {
    nodes: Vec<[u8; 32]>,
    start: u64,
}
impl Chain {
    fn new(secret: u8, len: usize, start: u64) -> Self {
        let mut nodes = vec![[secret; 32]];
        for _ in 0..len {
            let n = sha(nodes.last().unwrap());
            nodes.push(n);
        }
        Chain { nodes, start }
    }
    fn commit(&self) -> [u8; 32] { *self.nodes.last().unwrap() }
    fn len(&self) -> u64 { (self.nodes.len() - 1) as u64 }
    fn seed(&self, idx: u64) -> [u8; 32] {
        let rel = (idx - self.start) as usize;
        self.nodes[self.nodes.len() - 2 - rel]
    }
}

struct Env {
    ctx: ProgramTestContext,
    admin: Keypair,
    operator: Keypair,
    chains: [Chain; 3],
}

async fn send(ctx: &mut ProgramTestContext, ixs: &[Instruction], signers: &[&Keypair]) -> Result<(), String> {
    let bh = ctx.get_new_latest_blockhash().await.unwrap();
    let mut all: Vec<&Keypair> = vec![&ctx.payer];
    all.extend_from_slice(signers);
    let tx = Transaction::new_signed_with_payer(ixs, Some(&ctx.payer.pubkey()), &all, bh);
    ctx.banks_client.process_transaction(tx).await.map_err(|e| format!("{e:?}"))
}

async fn fetch<T: AccountDeserialize>(ctx: &mut ProgramTestContext, pk: Pubkey) -> T {
    let acc = ctx.banks_client.get_account(pk).await.unwrap().expect("account missing");
    T::try_deserialize(&mut acc.data.as_slice()).unwrap()
}

async fn exists(ctx: &mut ProgramTestContext, pk: Pubkey) -> bool {
    ctx.banks_client.get_account(pk).await.unwrap().is_some()
}

async fn balance(ctx: &mut ProgramTestContext, pk: Pubkey) -> u64 {
    ctx.banks_client.get_balance(pk).await.unwrap()
}

async fn clock(ctx: &mut ProgramTestContext) -> Clock {
    ctx.banks_client.get_sysvar::<Clock>().await.unwrap()
}

async fn advance_time(ctx: &mut ProgramTestContext, secs: i64) {
    let mut c = clock(ctx).await;
    c.unix_timestamp += secs;
    ctx.set_sysvar(&c);
}

async fn advance_slots(ctx: &mut ProgramTestContext, n: u64) {
    let c = clock(ctx).await;
    ctx.warp_to_slot(c.slot + n).unwrap();
}

fn ix<A: ToAccountMetas, D: InstructionData>(accounts: A, data: D) -> Instruction {
    Instruction { program_id: solplay::ID, accounts: accounts.to_account_metas(None), data: data.data() }
}

fn cfg(operator: Pubkey) -> solplay::HouseConfig {
    solplay::HouseConfig {
        operator,
        edge_bps: 100,
        max_payout_bps: 2_000,
        min_bet: 1_000_000,
        max_bet: 2 * SOL,
        crash_betting_secs: 8,
        colour_betting_secs: 30,
        bet_timeout_slots: 150,
        round_timeout_secs: 120,
        paused: false,
    }
}

async fn setup() -> Env {
    let mut pt = ProgramTest::new("solplay", solplay::ID, processor!(process));
    pt.prefer_bpf(false);
    let mut ctx = pt.start_with_context().await;
    let admin = Keypair::new();
    let operator = Keypair::new();
    let payer = ctx.payer.pubkey();
    send(
        &mut ctx,
        &[
            system_instruction::transfer(&payer, &admin.pubkey(), 200 * SOL),
            system_instruction::transfer(&payer, &operator.pubkey(), 10 * SOL),
        ],
        &[],
    )
    .await
    .unwrap();

    let init = ix(
        solplay::accounts::Initialize {
            admin: admin.pubkey(),
            house: house_pk(),
            vault: vault_pk(),
            system_program: system_program::ID,
        },
        solplay::instruction::Initialize { cfg: cfg(operator.pubkey()), initial_funding: 100 * SOL },
    );
    send(&mut ctx, &[init], &[&admin]).await.unwrap();

    let chains = [Chain::new(1, 64, 0), Chain::new(2, 64, 0), Chain::new(3, 64, 0)];
    for s in 0..3u8 {
        let a = ix(
            solplay::accounts::InitChain {
                admin: admin.pubkey(),
                house: house_pk(),
                chain: chain_pk(s),
                system_program: system_program::ID,
            },
            solplay::instruction::InitChain { stream: s },
        );
        let b = ix(
            solplay::accounts::CommitChain { operator: operator.pubkey(), house: house_pk(), chain: chain_pk(s) },
            solplay::instruction::CommitChain { commit: chains[s as usize].commit(), len: chains[s as usize].len() },
        );
        send(&mut ctx, &[a, b], &[&admin, &operator]).await.unwrap();
    }
    Env { ctx, admin, operator, chains }
}

async fn new_player(env: &mut Env, sol: u64) -> Keypair {
    let p = Keypair::new();
    let payer = env.ctx.payer.pubkey();
    let init = ix(
        solplay::accounts::InitPlayer {
            player: p.pubkey(),
            player_state: player_pk(&p.pubkey()),
            system_program: system_program::ID,
        },
        solplay::instruction::InitPlayer {},
    );
    send(&mut env.ctx, &[system_instruction::transfer(&payer, &p.pubkey(), sol * SOL), init], &[&p]).await.unwrap();
    p
}

async fn place_instant(env: &mut Env, p: &Keypair, game: u8, a: u32, b: u32, amount: u64, client: [u8; 32]) -> Result<Pubkey, String> {
    let ps: PlayerState = fetch(&mut env.ctx, player_pk(&p.pubkey())).await;
    let bet = bet_pk(&p.pubkey(), ps.nonce);
    let i = ix(
        solplay::accounts::PlaceInstantBet {
            player: p.pubkey(),
            player_state: player_pk(&p.pubkey()),
            bet,
            house: house_pk(),
            chain: chain_pk(STREAM_INSTANT),
            vault: vault_pk(),
            system_program: system_program::ID,
        },
        solplay::instruction::PlaceInstantBet { game, param_a: a, param_b: b, amount, client_seed: client },
    );
    send(&mut env.ctx, &[i], &[p]).await.map(|_| bet)
}

fn settle_instant_ix(op: Pubkey, bet: Pubkey, player: Pubkey, seed: [u8; 32]) -> Instruction {
    ix(
        solplay::accounts::SettleInstantBet {
            cranker: op,
            bet,
            player,
            player_state: player_pk(&player),
            house: house_pk(),
            chain: chain_pk(STREAM_INSTANT),
            vault: vault_pk(),
            system_program: system_program::ID,
        },
        solplay::instruction::SettleInstantBet { server_seed: seed },
    )
}

// ------------------------------------------------------------------ tests

#[tokio::test]
async fn instant_games_settle_and_pay_exactly() {
    let mut env = setup().await;
    let p = new_player(&mut env, 20).await;
    let amount = SOL / 10;

    // (game, a, b)
    let bets = [
        (GAME_DICE, 4_950u32, 0u32),
        (GAME_DICE, 9_000, 1),
        (GAME_LIMBO, 150, 0),
        (GAME_LIMBO, 101, 0),
        (GAME_PLINKO, 0, 0),
        (GAME_PLINKO, 2, 0),
        (GAME_MINES, 3, 0b1_0000_0000_0000_0000_0000_0011),
        (GAME_MINES, 1, 0b1),
    ];
    let mut total_paid = 0u64;
    let mut total_bet = 0u64;
    for (k, (game, a, b)) in bets.iter().enumerate() {
        let client = [k as u8 + 40; 32];
        let before = balance(&mut env.ctx, p.pubkey()).await;
        let bet = place_instant(&mut env, &p, *game, *a, *b, amount, client).await.unwrap();
        let stored: InstantBet = fetch(&mut env.ctx, bet).await;
        assert_eq!(stored.seed_index, k as u64);

        let seed = env.chains[0].seed(k as u64);
        // wrong seed is rejected
        let bad = settle_instant_ix(env.operator.pubkey(), bet, p.pubkey(), [9u8; 32]);
        assert!(send(&mut env.ctx, &[bad], &[&env.operator]).await.is_err());

        let good = settle_instant_ix(env.operator.pubkey(), bet, p.pubkey(), seed);
        let op = Keypair::from_bytes(&env.operator.to_bytes()).unwrap();
        send(&mut env.ctx, &[good], &[&op]).await.unwrap();
        assert!(!exists(&mut env.ctx, bet).await, "bet account closed");

        let h = instant_hash(&seed, &client, &bet.to_bytes());
        let (_, expected) = solplay::instant_outcome(&stored, &h);
        let after = balance(&mut env.ctx, p.pubkey()).await;
        // tx fees are paid by ctx.payer; the player put in amount + rent and got payout + rent back
        let delta = after as i128 - before as i128;
        assert_eq!(delta, expected as i128 - amount as i128, "game {game}");
        total_paid += expected;
        total_bet += amount;
    }
    let house: House = fetch(&mut env.ctx, house_pk()).await;
    assert_eq!(house.reserved, 0);
    assert_eq!(house.total_bets, bets.len() as u64);
    assert_eq!(house.total_wagered, total_bet);
    assert_eq!(house.total_paid, total_paid);
    let ps: PlayerState = fetch(&mut env.ctx, player_pk(&p.pubkey())).await;
    assert_eq!(ps.bets, bets.len() as u64);
    assert_eq!(ps.paid_out, total_paid);
}

#[tokio::test]
async fn seeds_must_be_revealed_in_order() {
    let mut env = setup().await;
    let p = new_player(&mut env, 5).await;
    let b0 = place_instant(&mut env, &p, GAME_DICE, 5_000, 0, SOL / 100, [1; 32]).await.unwrap();
    let b1 = place_instant(&mut env, &p, GAME_DICE, 5_000, 0, SOL / 100, [2; 32]).await.unwrap();
    let s0 = env.chains[0].seed(0);
    let s1 = env.chains[0].seed(1);
    // settling bet #1 first fails
    let i = settle_instant_ix(env.operator.pubkey(), b1, p.pubkey(), s1);
    let op = Keypair::from_bytes(&env.operator.to_bytes()).unwrap();
    assert!(send(&mut env.ctx, &[i], &[&op]).await.is_err());
    // both in one tx, in order, works (anyone can crank)
    let cranker = Keypair::new();
    let mut a = settle_instant_ix(env.operator.pubkey(), b0, p.pubkey(), s0);
    let mut b = settle_instant_ix(env.operator.pubkey(), b1, p.pubkey(), s1);
    a.accounts[0].pubkey = cranker.pubkey();
    b.accounts[0].pubkey = cranker.pubkey();
    send(&mut env.ctx, &[a, b], &[&cranker]).await.unwrap();
    let chain: SeedChain = fetch(&mut env.ctx, chain_pk(STREAM_INSTANT)).await;
    assert_eq!(chain.revealed_index, 2);
    assert_eq!(chain.last_hash, s1);
}

#[tokio::test]
async fn bad_params_limits_and_self_exclusion() {
    let mut env = setup().await;
    let p = new_player(&mut env, 50).await;
    // invalid params
    assert!(place_instant(&mut env, &p, GAME_DICE, 50, 0, SOL / 100, [0; 32]).await.is_err());
    assert!(place_instant(&mut env, &p, GAME_LIMBO, 100, 0, SOL / 100, [0; 32]).await.is_err());
    assert!(place_instant(&mut env, &p, GAME_PLINKO, 3, 0, SOL / 100, [0; 32]).await.is_err());
    assert!(place_instant(&mut env, &p, GAME_MINES, 24, 0b11, SOL / 100, [0; 32]).await.is_err());
    assert!(place_instant(&mut env, &p, GAME_MINES, 3, 0, SOL / 100, [0; 32]).await.is_err());
    assert!(place_instant(&mut env, &p, 7, 0, 0, SOL / 100, [0; 32]).await.is_err());
    // amount bounds
    assert!(place_instant(&mut env, &p, GAME_DICE, 5_000, 0, 10, [0; 32]).await.is_err());
    assert!(place_instant(&mut env, &p, GAME_DICE, 5_000, 0, 3 * SOL, [0; 32]).await.is_err());
    // payout above 20% of the free vault: 1 SOL at 1000x
    assert!(place_instant(&mut env, &p, GAME_LIMBO, 100_000, 0, SOL, [0; 32]).await.is_err());

    // self exclusion blocks new bets and can't be shortened
    let se = |secs| {
        ix(
            solplay::accounts::SelfExclude { player: p.pubkey(), player_state: player_pk(&p.pubkey()) },
            solplay::instruction::SelfExclude { seconds: secs },
        )
    };
    send(&mut env.ctx, &[se(3600)], &[&p]).await.unwrap();
    send(&mut env.ctx, &[se(10)], &[&p]).await.unwrap();
    assert!(place_instant(&mut env, &p, GAME_DICE, 5_000, 0, SOL / 100, [0; 32]).await.is_err());
    advance_time(&mut env.ctx, 3_601).await;
    assert!(place_instant(&mut env, &p, GAME_DICE, 5_000, 0, SOL / 100, [0; 32]).await.is_ok());
}

#[tokio::test]
async fn refund_after_timeout_then_chain_advances() {
    let mut env = setup().await;
    let p = new_player(&mut env, 5).await;
    let amount = SOL / 10;
    let bet = place_instant(&mut env, &p, GAME_DICE, 5_000, 0, amount, [5; 32]).await.unwrap();
    let refund = || {
        ix(
            solplay::accounts::RefundInstantBet {
                player: p.pubkey(),
                bet,
                house: house_pk(),
                vault: vault_pk(),
                system_program: system_program::ID,
            },
            solplay::instruction::RefundInstantBet {},
        )
    };
    assert!(send(&mut env.ctx, &[refund()], &[&p]).await.is_err(), "too early");
    advance_slots(&mut env.ctx, 200).await;
    let before = balance(&mut env.ctx, p.pubkey()).await;
    send(&mut env.ctx, &[refund()], &[&p]).await.unwrap();
    assert_eq!(balance(&mut env.ctx, p.pubkey()).await, before + amount);
    assert!(send(&mut env.ctx, &[refund()], &[&p]).await.is_err(), "double refund");
    let house: House = fetch(&mut env.ctx, house_pk()).await;
    assert_eq!(house.reserved, 0);
    // late reveal closes the refunded bet without paying again
    let before = balance(&mut env.ctx, p.pubkey()).await;
    let rent = balance(&mut env.ctx, bet).await;
    let i = settle_instant_ix(env.operator.pubkey(), bet, p.pubkey(), env.chains[0].seed(0));
    let op = Keypair::from_bytes(&env.operator.to_bytes()).unwrap();
    send(&mut env.ctx, &[i], &[&op]).await.unwrap();
    assert_eq!(balance(&mut env.ctx, p.pubkey()).await, before + rent);
    let house: House = fetch(&mut env.ctx, house_pk()).await;
    assert_eq!(house.total_bets, 0);
}

async fn open_round(env: &mut Env, game: u8, id: u64) -> Pubkey {
    let stream = if game == GAME_CRASH { STREAM_CRASH } else { STREAM_COLOUR };
    let r = round_pk(game, id);
    let i = ix(
        solplay::accounts::OpenRound {
            operator: env.operator.pubkey(),
            house: house_pk(),
            chain: chain_pk(stream),
            round: r,
            system_program: system_program::ID,
        },
        solplay::instruction::OpenRound { game, id },
    );
    let op = Keypair::from_bytes(&env.operator.to_bytes()).unwrap();
    send(&mut env.ctx, &[i], &[&op]).await.unwrap();
    r
}

async fn round_bet(env: &mut Env, p: &Keypair, round: Pubkey, sel: u8, auto: u64, amount: u64) -> Result<Pubkey, String> {
    let ps: PlayerState = fetch(&mut env.ctx, player_pk(&p.pubkey())).await;
    let rb = rbet_pk(&p.pubkey(), ps.nonce);
    let i = ix(
        solplay::accounts::PlaceRoundBet {
            player: p.pubkey(),
            player_state: player_pk(&p.pubkey()),
            round,
            round_bet: rb,
            house: house_pk(),
            vault: vault_pk(),
            system_program: system_program::ID,
        },
        solplay::instruction::PlaceRoundBet { selection: sel, auto_cashout_x100: auto, amount },
    );
    send(&mut env.ctx, &[i], &[p]).await.map(|_| rb)
}

fn reveal_ix(op: Pubkey, round: Pubkey, stream: u8, seed: [u8; 32]) -> Instruction {
    ix(
        solplay::accounts::RevealRound { cranker: op, round, chain: chain_pk(stream) },
        solplay::instruction::RevealRound { server_seed: seed },
    )
}

fn settle_round_ix(op: Pubkey, rb: Pubkey, round: Pubkey, player: Pubkey) -> Instruction {
    ix(
        solplay::accounts::SettleRoundBet {
            cranker: op,
            round_bet: rb,
            round,
            player,
            player_state: player_pk(&player),
            house: house_pk(),
            vault: vault_pk(),
            system_program: system_program::ID,
        },
        solplay::instruction::SettleRoundBet {},
    )
}

fn close_round_ix(op: Pubkey, round: Pubkey) -> Instruction {
    ix(
        solplay::accounts::CloseRound { operator: op, house: house_pk(), round },
        solplay::instruction::CloseRound {},
    )
}

#[tokio::test]
async fn colour_round_full_cycle() {
    let mut env = setup().await;
    let op = Keypair::from_bytes(&env.operator.to_bytes()).unwrap();
    let a = new_player(&mut env, 10).await;
    let b = new_player(&mut env, 10).await;
    let amount = SOL / 10;

    // wrong id rejected
    let bad = ix(
        solplay::accounts::OpenRound {
            operator: op.pubkey(),
            house: house_pk(),
            chain: chain_pk(STREAM_COLOUR),
            round: round_pk(GAME_COLOUR, 5),
            system_program: system_program::ID,
        },
        solplay::instruction::OpenRound { game: GAME_COLOUR, id: 5 },
    );
    assert!(send(&mut env.ctx, &[bad], &[&op]).await.is_err());

    let r = open_round(&mut env, GAME_COLOUR, 1).await;
    let sels = [COLOUR_GREEN, COLOUR_RED, COLOUR_VIOLET, COLOUR_BIG, COLOUR_SMALL, COLOUR_NUMBER_BASE + 3];
    let mut rbs = vec![];
    for (i, sel) in sels.iter().enumerate() {
        let p = if i % 2 == 0 { &a } else { &b };
        rbs.push((round_bet(&mut env, p, r, *sel, 0, amount).await.unwrap(), p.pubkey(), *sel));
    }
    assert!(round_bet(&mut env, &a, r, 7, 0, amount).await.is_err(), "invalid selection");
    assert!(round_bet(&mut env, &a, r, COLOUR_GREEN, 150, amount).await.is_err(), "crash param on colour");

    let seed = env.chains[2].seed(0);
    assert!(send(&mut env.ctx, &[reveal_ix(env.operator.pubkey(), r, STREAM_COLOUR, seed)], &[&op]).await.is_err(), "too early");
    advance_time(&mut env.ctx, 31).await;
    assert!(round_bet(&mut env, &a, r, COLOUR_GREEN, 0, amount).await.is_err(), "betting closed");
    // wrong chain account is rejected
    assert!(send(&mut env.ctx, &[reveal_ix(env.operator.pubkey(), r, STREAM_CRASH, env.chains[1].seed(0))], &[&op]).await.is_err());
    send(&mut env.ctx, &[reveal_ix(env.operator.pubkey(), r, STREAM_COLOUR, seed)], &[&op]).await.unwrap();

    let round: Round = fetch(&mut env.ctx, r).await;
    assert_eq!(round.status, ROUND_REVEALED);
    let n = colour_number(&round_hash(&seed, &r.to_bytes()));
    assert_eq!(round.result, n);
    assert!(send(&mut env.ctx, &[close_round_ix(env.operator.pubkey(), r)], &[&op]).await.is_err(), "bets unsettled");

    for (rb, player, sel) in rbs {
        let before = balance(&mut env.ctx, player).await;
        let rent = balance(&mut env.ctx, rb).await;
        send(&mut env.ctx, &[settle_round_ix(env.operator.pubkey(), rb, r, player)], &[&op]).await.unwrap();
        let expected = if colour_wins(sel, n) { colour_payout(amount, sel, 100) } else { 0 };
        assert_eq!(balance(&mut env.ctx, player).await, before + rent + expected, "sel {sel} n {n}");
    }
    send(&mut env.ctx, &[close_round_ix(env.operator.pubkey(), r)], &[&op]).await.unwrap();
    assert!(!exists(&mut env.ctx, r).await);
    let house: House = fetch(&mut env.ctx, house_pk()).await;
    assert_eq!(house.reserved, 0);
    assert_eq!(house.colour_round_id, 1);
    // next round uses the next seed
    let r2 = open_round(&mut env, GAME_COLOUR, 2).await;
    let round2: Round = fetch(&mut env.ctx, r2).await;
    assert_eq!(round2.seed_index, 1);
}

#[tokio::test]
async fn crash_round_auto_and_manual_cashout() {
    let mut env = setup().await;
    let op = Keypair::from_bytes(&env.operator.to_bytes()).unwrap();
    let a = new_player(&mut env, 10).await;
    let b = new_player(&mut env, 10).await;
    let c = new_player(&mut env, 10).await;
    let amount = SOL / 10;

    let r = open_round(&mut env, GAME_CRASH, 1).await;
    let seed = env.chains[1].seed(0);
    let crash = crash_point_x100(&round_hash(&seed, &r.to_bytes()), 100);
    println!("crash point for test round: {}", crash);

    assert!(round_bet(&mut env, &a, r, 0, 100, amount).await.is_err(), "target below 1.01x");
    assert!(round_bet(&mut env, &a, r, 1, 150, amount).await.is_err(), "selection on crash");
    let rb_low = round_bet(&mut env, &a, r, 0, 101, amount).await.unwrap(); // auto 1.01x
    let rb_high = round_bet(&mut env, &b, r, 0, 5_000, amount).await.unwrap(); // auto 50x
    let rb_manual = round_bet(&mut env, &c, r, 0, 9_000, amount).await.unwrap(); // will cash out by hand

    let start = ix(
        solplay::accounts::StartCrash { operator: op.pubkey(), house: house_pk(), round: r },
        solplay::instruction::StartCrash {},
    );
    assert!(send(&mut env.ctx, &[start.clone()], &[&op]).await.is_err(), "betting still open");
    advance_time(&mut env.ctx, 9).await;
    send(&mut env.ctx, &[start], &[&op]).await.unwrap();
    let round: Round = fetch(&mut env.ctx, r).await;
    assert_eq!(round.status, ROUND_RUNNING);

    // manual cash out after 3 slots => 1.09x
    advance_slots(&mut env.ctx, 3).await;
    let cash = ix(
        solplay::accounts::CashOut { player: c.pubkey(), round_bet: rb_manual, round: r },
        solplay::instruction::CashOut {},
    );
    send(&mut env.ctx, &[cash.clone()], &[&c]).await.unwrap();
    let stored: RoundBet = fetch(&mut env.ctx, rb_manual).await;
    let now: Clock = clock(&mut env.ctx).await;
    assert_eq!(stored.cashout_x100, crash_multiplier_x100(now.slot - round.start_slot));
    assert!(send(&mut env.ctx, &[cash], &[&c]).await.is_err(), "only one cash out");

    // reveal before the curve reaches the crash point fails (unless it already has)
    let need = crash_slots_to_reach(crash);
    let elapsed = clock(&mut env.ctx).await.slot - round.start_slot;
    if elapsed < need {
        assert!(send(&mut env.ctx, &[reveal_ix(env.operator.pubkey(), r, STREAM_CRASH, seed)], &[&op]).await.is_err());
        advance_slots(&mut env.ctx, need - elapsed).await;
    }
    send(&mut env.ctx, &[reveal_ix(env.operator.pubkey(), r, STREAM_CRASH, seed)], &[&op]).await.unwrap();
    let round: Round = fetch(&mut env.ctx, r).await;
    assert_eq!(round.result, crash);

    for (rb, player, target) in [
        (rb_low, a.pubkey(), 101u64),
        (rb_high, b.pubkey(), 5_000),
        (rb_manual, c.pubkey(), stored.cashout_x100),
    ] {
        let before = balance(&mut env.ctx, player).await;
        let rent = balance(&mut env.ctx, rb).await;
        send(&mut env.ctx, &[settle_round_ix(env.operator.pubkey(), rb, r, player)], &[&op]).await.unwrap();
        let expected = if crash >= target { mult_payout(amount, target) } else { 0 };
        assert_eq!(balance(&mut env.ctx, player).await, before + rent + expected, "target {target} crash {crash}");
    }
    send(&mut env.ctx, &[close_round_ix(env.operator.pubkey(), r)], &[&op]).await.unwrap();
    let house: House = fetch(&mut env.ctx, house_pk()).await;
    assert_eq!(house.reserved, 0);
}

#[tokio::test]
async fn round_refund_when_house_disappears() {
    let mut env = setup().await;
    let a = new_player(&mut env, 10).await;
    let amount = SOL / 10;
    let r = open_round(&mut env, GAME_COLOUR, 1).await;
    let rb = round_bet(&mut env, &a, r, COLOUR_RED, 0, amount).await.unwrap();
    let refund = ix(
        solplay::accounts::RefundRoundBet {
            player: a.pubkey(),
            round_bet: rb,
            round: r,
            house: house_pk(),
            vault: vault_pk(),
            system_program: system_program::ID,
        },
        solplay::instruction::RefundRoundBet {},
    );
    advance_time(&mut env.ctx, 60).await;
    assert!(send(&mut env.ctx, &[refund.clone()], &[&a]).await.is_err(), "too early");
    advance_time(&mut env.ctx, 120).await;
    let before = balance(&mut env.ctx, a.pubkey()).await;
    send(&mut env.ctx, &[refund], &[&a]).await.unwrap();
    assert_eq!(balance(&mut env.ctx, a.pubkey()).await, before + amount);
    // the refunded bet account can be closed by anyone; no second payout
    let op = Keypair::from_bytes(&env.operator.to_bytes()).unwrap();
    let rent = balance(&mut env.ctx, rb).await;
    send(&mut env.ctx, &[settle_round_ix(env.operator.pubkey(), rb, r, a.pubkey())], &[&op]).await.unwrap();
    assert_eq!(balance(&mut env.ctx, a.pubkey()).await, before + amount + rent);
}

#[tokio::test]
async fn admin_controls() {
    let mut env = setup().await;
    let p = new_player(&mut env, 10).await;
    let admin = Keypair::from_bytes(&env.admin.to_bytes()).unwrap();
    let op = Keypair::from_bytes(&env.operator.to_bytes()).unwrap();

    // non-admin cannot update config or withdraw
    let mut c = cfg(op.pubkey());
    c.paused = true;
    let upd = |who: Pubkey, c: solplay::HouseConfig| {
        ix(
            solplay::accounts::UpdateConfig { admin: who, house: house_pk() },
            solplay::instruction::UpdateConfig { cfg: c, new_admin: None },
        )
    };
    assert!(send(&mut env.ctx, &[upd(p.pubkey(), c.clone())], &[&p]).await.is_err());
    send(&mut env.ctx, &[upd(admin.pubkey(), c)], &[&admin]).await.unwrap();
    assert!(place_instant(&mut env, &p, GAME_DICE, 5_000, 0, SOL / 100, [0; 32]).await.is_err(), "paused");
    let mut bad = cfg(op.pubkey());
    bad.edge_bps = 900;
    assert!(send(&mut env.ctx, &[upd(admin.pubkey(), bad)], &[&admin]).await.is_err(), "edge > 5%");
    send(&mut env.ctx, &[upd(admin.pubkey(), cfg(op.pubkey()))], &[&admin]).await.unwrap();

    // a pending bet reserves liquidity that cannot be withdrawn
    let _bet = place_instant(&mut env, &p, GAME_LIMBO, 10_000, 0, SOL / 10, [0; 32]).await.unwrap(); // 100x => 10 SOL reserved
    let house: House = fetch(&mut env.ctx, house_pk()).await;
    assert_eq!(house.reserved, 10 * SOL);
    let free = balance(&mut env.ctx, vault_pk()).await - 890_880;
    let wd = |amt| {
        ix(
            solplay::accounts::WithdrawVault {
                admin: admin.pubkey(),
                house: house_pk(),
                vault: vault_pk(),
                system_program: system_program::ID,
            },
            solplay::instruction::WithdrawVault { amount: amt },
        )
    };
    assert!(send(&mut env.ctx, &[wd(free - 9 * SOL)], &[&admin]).await.is_err());
    send(&mut env.ctx, &[wd(free - 10 * SOL)], &[&admin]).await.unwrap();

    // operator-only actions
    let fake = Keypair::new();
    let mut i = ix(
        solplay::accounts::OpenRound {
            operator: fake.pubkey(),
            house: house_pk(),
            chain: chain_pk(STREAM_CRASH),
            round: round_pk(GAME_CRASH, 1),
            system_program: system_program::ID,
        },
        solplay::instruction::OpenRound { game: GAME_CRASH, id: 1 },
    );
    let payer = env.ctx.payer.pubkey();
    send(&mut env.ctx, &[system_instruction::transfer(&payer, &fake.pubkey(), SOL)], &[]).await.unwrap();
    assert!(send(&mut env.ctx, &[i.clone()], &[&fake]).await.is_err());
    // colour chain for a crash round is rejected
    i.accounts[0].pubkey = op.pubkey();
    i.accounts[2].pubkey = chain_pk(STREAM_COLOUR);
    assert!(send(&mut env.ctx, &[i], &[&op]).await.is_err());
    // commit while seeds are pending is rejected
    let commit = ix(
        solplay::accounts::CommitChain { operator: op.pubkey(), house: house_pk(), chain: chain_pk(STREAM_INSTANT) },
        solplay::instruction::CommitChain { commit: [1; 32], len: 10 },
    );
    assert!(send(&mut env.ctx, &[commit], &[&op]).await.is_err());
}

