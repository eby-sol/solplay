"use client";
import { useState } from "react";
import BetAmount from "@/components/BetAmount";
import InstantHistory from "@/components/InstantHistory";
import PlayButton from "@/components/PlayButton";
import { GAME } from "@/lib/fairness";
import { useHouse } from "@/lib/hooks";
import { useInstantBet } from "@/lib/instant";
import { fmtMult, fmtSol, toLamports } from "@/lib/program";

export default function LimboPage() {
  const { house } = useHouse();
  const edge = house?.edgeBps ?? 100;
  const [amount, setAmount] = useState(0.01);
  const [target, setTarget] = useState(2);
  const { play, phase, error, history } = useInstantBet(GAME.LIMBO);
  const last = history[0];
  const targetX100 = Math.round(Math.min(1000, Math.max(1.01, target)) * 100);
  const chance = ((10_000 - edge) / 100) * (100 / targetX100);

  return (
    <>
      <h1 className="game-title">Limbo</h1>
      <p className="game-sub">Name a multiplier. If the drawn number reaches it, you win that multiple of your bet.</p>
      <div className="game-layout">
        <section className="panel controls">
          <BetAmount value={amount} onChange={setAmount} disabled={phase === "signing" || phase === "waiting"} />
          <div className="field">
            <label htmlFor="target">Target multiplier</label>
            <div className="input-row">
              <input id="target" className="input" type="number" min={1.01} max={1000} step={0.01} value={target} onChange={(e) => setTarget(Number(e.target.value))} />
              {[2, 10, 100].map((t) => (
                <button key={t} className="mini-btn" onClick={() => setTarget(t)}>{t}×</button>
              ))}
            </div>
          </div>
          <div className="stat-line"><span>Win chance</span><b>{chance.toFixed(2)}%</b></div>
          <div className="stat-line"><span>Win pays</span><b>{(amount * targetX100 / 100).toFixed(4)} SOL</b></div>
          <div style={{ height: 16 }} />
          <PlayButton phase={phase} onClick={() => play(targetX100, 0, toLamports(amount))} />
          {error && <div className="error" role="alert">{error}</div>}
        </section>
        <section className="panel" aria-live="polite">
          <div className="readout" style={{ fontSize: "clamp(72px, 13vw, 160px)", color: last ? (last.payout > 0n ? "var(--jade)" : "var(--coral)") : "var(--muted)" }}>
            {last ? fmtMult(last.outcome) : "1.00×"}
          </div>
          <p className="hint">
            {last ? (last.payout > 0n ? `Reached ${fmtMult(last.paramA)}: won ${fmtSol(last.payout)} SOL` : `Needed ${fmtMult(last.paramA)}`) : `Target ${fmtMult(targetX100)}`}
          </p>
          <h2 style={{ fontSize: 18, marginTop: 28 }}>History</h2>
          <InstantHistory items={history} describe={(r) => `${fmtMult(r.outcome)} / ${fmtMult(r.paramA)}`} />
        </section>
      </div>
    </>
  );
}
