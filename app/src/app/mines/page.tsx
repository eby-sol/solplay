"use client";
import { useMemo, useState } from "react";
import BetAmount from "@/components/BetAmount";
import InstantHistory from "@/components/InstantHistory";
import PlayButton from "@/components/PlayButton";
import { GAME, choose } from "@/lib/fairness";
import { useHouse } from "@/lib/hooks";
import { useInstantBet } from "@/lib/instant";
import { fmtSol, toLamports } from "@/lib/program";

const popcount = (n: number) => n.toString(2).split("1").length - 1;

export default function MinesPage() {
  const { house } = useHouse();
  const edge = house?.edgeBps ?? 100;
  const [amount, setAmount] = useState(0.01);
  const [mines, setMines] = useState(3);
  const [picks, setPicks] = useState(0);
  const { play, phase, error, history } = useInstantBet(GAME.MINES);
  const [shown, setShown] = useState<{ layout: number; picks: number } | null>(null);
  const busy = phase === "signing" || phase === "waiting";

  const k = popcount(picks);
  const mult = useMemo(() => {
    if (!k) return 0;
    return ((10_000 - edge) / 10_000) * (Number(choose(25, k)) / Number(choose(25 - mines, k)));
  }, [k, mines, edge]);

  const toggle = (i: number) => {
    if (busy) return;
    setShown(null);
    const next = picks ^ (1 << i);
    if (popcount(next) <= 25 - mines) setPicks(next);
  };
  const go = async () => {
    const r = await play(mines, picks, toLamports(amount));
    if (r) setShown({ layout: Number(r.outcome), picks: r.paramB });
  };

  return (
    <>
      <h1 className="game-title">Mines</h1>
      <p className="game-sub">Pick the tiles you trust, then reveal. Clear every tile you picked to win. More picks or more mines pays more.</p>
      <div className="game-layout">
        <section className="panel controls">
          <BetAmount value={amount} onChange={setAmount} disabled={busy} />
          <div className="field">
            <label htmlFor="mines">Mines: {mines}</label>
            <input id="mines" type="range" min={1} max={24} value={mines} disabled={busy}
              onChange={(e) => { const m = Number(e.target.value); setMines(m); setShown(null); if (popcount(picks) > 25 - m) setPicks(0); }} />
          </div>
          <div className="stat-line"><span>Tiles picked</span><b>{k}</b></div>
          <div className="stat-line"><span>Multiplier</span><b>{k ? mult.toFixed(4) + "×" : "pick tiles"}</b></div>
          <div className="stat-line"><span>Win pays</span><b>{k ? (amount * mult).toFixed(4) + " SOL" : "–"}</b></div>
          <div style={{ height: 16 }} />
          <PlayButton phase={phase} label="Reveal" disabled={!k} onClick={go} />
          <button className="link-btn" style={{ marginTop: 12 }} onClick={() => { setPicks(0); setShown(null); }} disabled={busy}>Clear picks</button>
          {error && <div className="error" role="alert">{error}</div>}
        </section>
        <section className="panel">
          <div className="mines-grid" role="group" aria-label="Tiles">
            {Array.from({ length: 25 }, (_, i) => {
              const picked = (picks >> i) & 1;
              let cls = "mine-tile";
              let face = "";
              if (shown) {
                const bomb = (shown.layout >> i) & 1;
                const was = (shown.picks >> i) & 1;
                cls += bomb ? (was ? " picked-bomb" : " bomb") : was ? " gem" : "";
                face = bomb ? "✹" : was ? "◆" : "";
              }
              return (
                <button key={i} className={cls} aria-pressed={!shown && !!picked} aria-label={`Tile ${i + 1}`} onClick={() => toggle(i)} disabled={busy}>
                  {face}
                </button>
              );
            })}
          </div>
          {shown && history[0] && (
            <p className="hint" style={{ textAlign: "center" }} aria-live="polite">
              {history[0].payout > 0n ? `All clear. Won ${fmtSol(history[0].payout)} SOL` : "Hit a mine."} Pick again or press Reveal to replay the same tiles.
            </p>
          )}
          <h2 style={{ fontSize: 18, marginTop: 28 }}>History</h2>
          <InstantHistory items={history} describe={(r) => `${popcount(r.paramB)} picks · ${r.paramA} mines`} />
        </section>
      </div>
    </>
  );
}
