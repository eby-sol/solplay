"use client";
import { useCallback, useEffect, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import BetAmount from "@/components/BetAmount";
import PlayButton from "@/components/PlayButton";
import { GAME, multPayout } from "@/lib/fairness";
import { useFrame, useLiveRound } from "@/lib/hooks";
import {
  big,
  bn,
  fmtMult,
  fmtSol,
  friendlyError,
  pdas,
  playerPrelude,
  short,
  toLamports,
  useProgram,
  useSender,
} from "@/lib/program";

interface BetRow {
  pk: PublicKey;
  player: PublicKey;
  amount: bigint;
  auto: bigint;
  cashout: bigint;
}

const ROUND_FIELD_OFFSET = 8 + 32;

export default function CrashPage() {
  const program = useProgram();
  const send = useSender();
  const { publicKey } = useWallet();
  const { round, lastResult, nowChain, nowSlot } = useLiveRound(GAME.CRASH, (h) => big(h.crashRoundId), 1000);
  const [amount, setAmount] = useState(0.01);
  const [auto, setAuto] = useState(2);
  const [bets, setBets] = useState<BetRow[]>([]);
  const [phase, setPhase] = useState("idle");
  const [error, setError] = useState<string | null>(null);
  const [recent, setRecent] = useState<{ id: bigint; x: bigint }[]>([]);
  const running = round?.status === 1;
  useFrame(!!round && round.status !== 2);

  // round bets
  const loadBets = useCallback(async () => {
    if (!round) return;
    try {
      const all = await program.account.roundBet.all([
        { memcmp: { offset: ROUND_FIELD_OFFSET, bytes: round.pk.toBase58() } },
      ]);
      setBets(
        all.map((b) => ({
          pk: b.publicKey,
          player: b.account.player,
          amount: big(b.account.amount),
          auto: big(b.account.autoCashoutX100),
          cashout: big(b.account.cashoutX100),
        })),
      );
    } catch {}
  }, [program, round?.pk.toBase58()]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    loadBets();
    const t = setInterval(loadBets, 4000);
    return () => clearInterval(t);
  }, [loadBets]);

  useEffect(() => {
    if (lastResult) setRecent((r) => [{ id: lastResult.id, x: lastResult.result }, ...r.filter((x) => x.id !== lastResult.id)].slice(0, 14));
  }, [lastResult]);

  // ---- live numbers
  const now = nowChain();
  const secsLeft = round ? Math.max(0, round.lockTs - now) : 0;
  // leave time for wallet approval + confirmation before the on-chain cutoff
  const bettingOpen = round?.status === 0 && secsLeft > 3;
  const elapsedSlots = running ? Math.max(0, nowSlot() - round!.startSlot) : 0;
  const liveMult = running ? Math.min(1000, Math.pow(1.03, elapsedSlots)) : 1;
  const crashed = round?.status === 2;
  const shownMult = crashed ? Number(round!.result) / 100 : liveMult;

  const mine = publicKey ? bets.filter((b) => b.player.equals(publicKey)) : [];
  const myOpen = mine.find((b) => b.cashout === 0n);
  const myCashed = mine.find((b) => b.cashout > 0n);

  const placeBet = async () => {
    if (!publicKey || !round) return;
    setError(null);
    try {
      setPhase("signing");
      const { ixs, nonce } = await playerPrelude(program, publicKey);
      ixs.push(
        await program.methods
          .placeRoundBet(0, bn(Math.round(auto * 100)), bn(toLamports(amount)))
          .accountsStrict({
            player: publicKey,
            playerState: pdas.player(publicKey),
            round: round.pk,
            roundBet: pdas.roundBet(publicKey, nonce),
            house: pdas.house(),
            vault: pdas.vault(),
            systemProgram: SystemProgram.programId,
          })
          .instruction(),
      );
      await send(ixs);
      await loadBets();
      setPhase("idle");
    } catch (e) {
      setError(friendlyError(e));
      setPhase("idle");
    }
  };

  const cashOut = async () => {
    if (!publicKey || !round || !myOpen) return;
    setError(null);
    try {
      setPhase("signing");
      const ix = await program.methods
        .cashOut()
        .accountsStrict({ player: publicKey, roundBet: myOpen.pk, round: round.pk })
        .instruction();
      await send([ix]);
      await loadBets();
      setPhase("idle");
    } catch (e) {
      setError(friendlyError(e));
      setPhase("idle");
    }
  };

  // ---- curve
  const W = 800;
  const H = 400;
  const maxX = Math.max(30, elapsedSlots * 1.15, crashed ? Math.log(shownMult) / Math.log(1.03) : 0);
  const maxY = Math.max(2, shownMult * 1.2);
  const pts: string[] = [];
  const lastX = crashed ? Math.log(Math.max(1, shownMult)) / Math.log(1.03) : elapsedSlots;
  for (let s = 0; s <= lastX; s += Math.max(0.5, lastX / 120)) {
    const m = Math.pow(1.03, s);
    pts.push(`${(s / maxX) * W},${H - ((m - 1) / (maxY - 1)) * (H - 40)}`);
  }

  let status = "Connecting to the table";
  if (round?.status === 0) status = secsLeft > 0 ? `Betting closes in ${secsLeft.toFixed(1)}s · ${round.bets} bet${round.bets === 1 ? "" : "s"} in` : "Launching";
  if (running) status = "Cash out before it crashes";
  if (crashed) status = `Round #${round!.id} crashed. Next round opening`;

  const myResult = (b: BetRow) => {
    const target = b.cashout > 0n ? b.cashout : b.auto;
    if (!crashed) return b.cashout > 0n ? `cashed ${fmtMult(b.cashout)}` : `auto ${fmtMult(b.auto)}`;
    return round!.result >= target ? `won ${fmtSol(multPayout(b.amount, target))}` : "lost";
  };

  return (
    <>
      <h1 className="game-title">Crash</h1>
      <p className="game-sub">The multiplier climbs until it crashes. Set an auto cash-out, or press Cash out yourself while it&apos;s rising.</p>
      <div className="round-strip" aria-label="Recent crash points">
        {recent.map((r) => (
          <span key={r.id.toString()} className={"round-pill " + (r.x >= 200n ? "hot" : r.x < 120n ? "cold" : "")}>{fmtMult(r.x)}</span>
        ))}
      </div>
      <div className="game-layout">
        <section className="panel controls">
          <BetAmount value={amount} onChange={setAmount} disabled={phase !== "idle"} />
          <div className="field">
            <label htmlFor="auto">Auto cash-out at</label>
            <div className="input-row">
              <input id="auto" className="input" type="number" min={1.01} max={1000} step={0.01} value={auto} onChange={(e) => setAuto(Number(e.target.value))} />
              {[1.5, 2, 5].map((t) => (
                <button key={t} className="mini-btn" onClick={() => setAuto(t)}>{t}×</button>
              ))}
            </div>
          </div>
          <div className="stat-line"><span>Auto cash-out pays</span><b>{(amount * auto).toFixed(4)} SOL</b></div>
          <div style={{ height: 16 }} />
          {running && myOpen && !myCashed && liveMult * 100 < Number(myOpen.auto) ? (
            <PlayButton className="secondary" phase={phase} label={`Cash out ${(Number(myOpen.amount) * liveMult / 1e9).toFixed(4)} SOL`} onClick={cashOut} />
          ) : (
            <PlayButton phase={phase} label={bettingOpen ? `Place bet (${Math.floor(secsLeft - 3)}s)` : "Betting opens next round"} disabled={!bettingOpen} onClick={placeBet} />
          )}
          {error && <div className="error" role="alert">{error}</div>}
          {mine.length > 0 && (
            <div style={{ marginTop: 16 }}>
              {mine.map((b) => (
                <div key={b.pk.toBase58()} className="stat-line"><span>Your {fmtSol(b.amount)} SOL</span><b>{myResult(b)}</b></div>
              ))}
            </div>
          )}
          <p className="hint">Cash-outs are recorded on-chain at the slot your transaction lands, so allow for about half a second of network delay.</p>
        </section>

        <section className="panel crash-stage" aria-live="off">
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden>
            <polyline points={pts.join(" ")} fill="none" stroke={crashed ? "var(--coral)" : "var(--gold)"} strokeWidth={4} vectorEffect="non-scaling-stroke" />
          </svg>
          <div className={"readout crash-mult" + (crashed ? " crashed" : "")} role="status">
            {shownMult.toFixed(2)}×
          </div>
          <div className="crash-status">{status}</div>
        </section>
      </div>

      <section className="panel" style={{ marginTop: 20 }}>
        <h2 style={{ fontSize: 18, marginTop: 0 }}>This round</h2>
        {bets.length === 0 ? (
          <p className="hint">No bets yet this round.</p>
        ) : (
          <table className="history">
            <thead><tr><th>Player</th><th>Bet</th><th>Target</th><th>Result</th></tr></thead>
            <tbody>
              {bets.map((b) => (
                <tr key={b.pk.toBase58()}>
                  <td>{short(b.player)}</td>
                  <td>{fmtSol(b.amount)}</td>
                  <td>{b.cashout > 0n ? `cashed ${fmtMult(b.cashout)}` : fmtMult(b.auto)}</td>
                  <td className={crashed ? (round!.result >= (b.cashout || b.auto) ? "win" : "loss") : undefined}>{myResult(b)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
