"use client";
import { useState } from "react";
import BetAmount from "@/components/BetAmount";
import InstantHistory from "@/components/InstantHistory";
import PlayButton from "@/components/PlayButton";
import { GAME } from "@/lib/fairness";
import { useHouse } from "@/lib/hooks";
import { useInstantBet } from "@/lib/instant";
import { fmtSol, toLamports } from "@/lib/program";

export default function DicePage() {
  const { house } = useHouse();
  const edge = house?.edgeBps ?? 100;
  const [amount, setAmount] = useState(0.01);
  const [chance, setChance] = useState(49.5); // percent
  const [over, setOver] = useState(false);
  const { play, phase, error, history } = useInstantBet(GAME.DICE);
  const last = history[0];
  const chanceBps = Math.round(chance * 100);
  const mult = (10_000 - edge) / chanceBps;
  const roll = last ? Number(last.outcome) / 100 : null;
  const won = last ? last.payout > 0n : false;

  // win zone on the 0–100 track
  const zoneStart = over ? 100 - chance : 0;
  const track = `linear-gradient(90deg, var(--coral) 0 ${zoneStart}%, var(--jade) ${zoneStart}% ${zoneStart + chance}%, var(--coral) ${zoneStart + chance}% 100%)`;

  return (
    <>
      <h1 className="game-title">Dice</h1>
      <p className="game-sub">Pick your odds. A roll from 0.00 to 99.99 lands in the green zone or it doesn&apos;t.</p>
      <div className="game-layout">
        <section className="panel controls" aria-label="Bet controls">
          <BetAmount value={amount} onChange={setAmount} disabled={phase === "signing" || phase === "waiting"} />
          <div className="field">
            <label>Win when the roll is</label>
            <div className="seg" role="group">
              <button aria-pressed={!over} onClick={() => setOver(false)}>Under {chance.toFixed(2)}</button>
              <button aria-pressed={over} onClick={() => setOver(true)}>Over {(100 - chance).toFixed(2)}</button>
            </div>
          </div>
          <div className="field">
            <label htmlFor="chance">Win chance: {chance.toFixed(2)}%</label>
            <input id="chance" type="range" min={1} max={98} step={0.5} value={chance} onChange={(e) => setChance(Number(e.target.value))} />
          </div>
          <div className="stat-line"><span>Multiplier</span><b>{mult.toFixed(4)}×</b></div>
          <div className="stat-line"><span>Win pays</span><b>{(amount * mult).toFixed(4)} SOL</b></div>
          <div style={{ height: 16 }} />
          <PlayButton phase={phase} label="Roll" onClick={() => play(chanceBps, over ? 1 : 0, toLamports(amount))} />
          {error && <div className="error" role="alert">{error}</div>}
        </section>

        <section className="panel" aria-live="polite">
          <div className="readout" style={{ fontSize: "clamp(64px, 11vw, 132px)", color: last ? (won ? "var(--jade)" : "var(--coral)") : "var(--muted)" }}>
            {roll !== null ? roll.toFixed(2) : "--.--"}
          </div>
          <p className="hint" style={{ marginTop: 8 }}>
            {last ? (won ? `Won ${fmtSol(last.payout)} SOL` : "No win this time") : "Your roll appears here"}
          </p>
          <div className="dice-track" style={{ background: track }}>
            {roll !== null && <div className="dice-marker" style={{ left: `${roll}%` }}>{roll.toFixed(2)}</div>}
          </div>
          <div className="stat-line"><span>0</span><span>25</span><span>50</span><span>75</span><span>100</span></div>
          <h2 style={{ fontSize: 18, marginTop: 28 }}>History</h2>
          <InstantHistory
            items={history}
            describe={(r) => `${(Number(r.outcome) / 100).toFixed(2)} ${r.paramB ? ">" : "<"} ${r.paramB ? ((10000 - r.paramA) / 100).toFixed(2) : (r.paramA / 100).toFixed(2)}`}
          />
        </section>
      </div>
    </>
  );
}
