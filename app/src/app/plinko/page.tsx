"use client";
import { useEffect, useState } from "react";
import BetAmount from "@/components/BetAmount";
import InstantHistory from "@/components/InstantHistory";
import PlayButton from "@/components/PlayButton";
import { GAME, PLINKO_TABLES, r64 } from "@/lib/fairness";
import { useInstantBet, type InstantResult } from "@/lib/instant";
import { fmtSol, toLamports } from "@/lib/program";

const ROWS = 12;
const W = 520;
const GAP_X = 36;
const GAP_Y = 30;
const TOP = 24;
const CX = W / 2;
const RISKS = ["Low", "Medium", "High"];

function slotColour(mult: number) {
  if (mult >= 1000) return "var(--coral)";
  if (mult >= 200) return "#f08a3c";
  if (mult >= 110) return "var(--gold)";
  if (mult >= 100) return "#cdbf92";
  return "#8f93b8";
}

/** The ball's real path: bit i of the result hash = bounce direction on row i. */
function pathOf(r: InstantResult) {
  const bits = r64(r.rawHash);
  const pts: [number, number][] = [[CX, TOP - 14]];
  let rights = 0;
  for (let i = 0; i < ROWS; i++) {
    if ((bits >> BigInt(i)) & 1n) rights++;
    pts.push([CX + (rights - (i + 1) / 2) * GAP_X, TOP + (i + 1) * GAP_Y - 8]);
  }
  return pts;
}

export default function PlinkoPage() {
  const [amount, setAmount] = useState(0.01);
  const [risk, setRisk] = useState(1);
  const { play, phase, error, history } = useInstantBet(GAME.PLINKO);
  const [ball, setBall] = useState<{ pts: [number, number][]; step: number; slot: number } | null>(null);
  const table = PLINKO_TABLES[risk];

  useEffect(() => {
    if (!ball || ball.step >= ball.pts.length - 1) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const t = setTimeout(() => setBall((b) => b && { ...b, step: reduce ? b.pts.length - 1 : b.step + 1 }), 110);
    return () => clearTimeout(t);
  }, [ball]);

  const drop = async () => {
    const r = await play(risk, 0, toLamports(amount));
    if (r) setBall({ pts: pathOf(r), step: 0, slot: Number(r.outcome) });
  };
  const landed = ball && ball.step >= ball.pts.length - 1;
  const last = history[0];
  const height = TOP + ROWS * GAP_Y + 10;

  return (
    <>
      <h1 className="game-title">Plinko</h1>
      <p className="game-sub">Drop a ball through twelve rows of pegs. Where it lands sets your multiplier. The path you see is the real one, read straight from the result hash.</p>
      <div className="game-layout">
        <section className="panel controls">
          <BetAmount value={amount} onChange={setAmount} disabled={phase === "signing" || phase === "waiting"} />
          <div className="field">
            <label>Risk</label>
            <div className="seg" role="group">
              {RISKS.map((name, i) => (
                <button key={name} aria-pressed={risk === i} onClick={() => setRisk(i)}>{name}</button>
              ))}
            </div>
          </div>
          <div className="stat-line"><span>Edge slots pay</span><b>{(table[0] / 100).toFixed(1)}×</b></div>
          <div className="stat-line"><span>Centre slot pays</span><b>{(table[6] / 100).toFixed(1)}×</b></div>
          <div style={{ height: 16 }} />
          <PlayButton phase={phase} label="Drop ball" onClick={drop} />
          {error && <div className="error" role="alert">{error}</div>}
          {landed && last && (
            <p className="hint" aria-live="polite">
              Landed on {(PLINKO_TABLES[last.paramA][ball!.slot] / 100).toFixed(1)}×, paid {fmtSol(last.payout)} SOL
            </p>
          )}
        </section>
        <section className="panel">
          <svg className="plinko-board" viewBox={`0 0 ${W} ${height}`} role="img" aria-label="Plinko board">
            {Array.from({ length: ROWS }, (_, i) =>
              Array.from({ length: i + 3 }, (_, j) => (
                <circle key={`${i}-${j}`} cx={CX + (j - (i + 2) / 2) * GAP_X} cy={TOP + i * GAP_Y} r={4} fill="#5a609a" />
              )),
            )}
            {ball && (
              <circle
                cx={ball.pts[ball.step][0]}
                cy={ball.pts[ball.step][1]}
                r={9}
                fill="var(--gold)"
                style={{ transition: "cx 110ms linear, cy 110ms ease-in" }}
              />
            )}
          </svg>
          <div className="plinko-slots" style={{ padding: `0 ${(W / 2 - 6.5 * GAP_X) / W * 100}%` }}>
            {table.map((m, i) => (
              <div key={i} className={"plinko-slot" + (landed && ball!.slot === i && last?.paramA === risk ? " hit" : "")} style={{ background: slotColour(m) }}>
                {m >= 1000 ? Math.round(m / 100) : (m / 100).toFixed(1)}
              </div>
            ))}
          </div>
          <h2 style={{ fontSize: 18, marginTop: 28 }}>History</h2>
          <InstantHistory items={history} describe={(r) => `${RISKS[r.paramA]} · ${(PLINKO_TABLES[r.paramA][Number(r.outcome)] / 100).toFixed(1)}×`} />
        </section>
      </div>
    </>
  );
}
