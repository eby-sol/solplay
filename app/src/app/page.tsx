"use client";
import Link from "next/link";
import { GAME } from "@/lib/fairness";
import { useFrame, useHouse, useLiveRound } from "@/lib/hooks";
import { big, fmtMult, fmtSol } from "@/lib/program";

function CrashLive() {
  const { round, nowSlot } = useLiveRound(GAME.CRASH, (h) => big(h.crashRoundId), 2500);
  useFrame(round?.status === 1);
  if (!round) return <span>Waiting for the house</span>;
  const m = round.status === 1 ? Math.pow(1.03, Math.max(0, nowSlot() - round.startSlot)) : round.status === 2 ? Number(round.result) / 100 : 1;
  return (
    <>
      <span className="readout" style={{ color: round.status === 2 ? "var(--coral)" : undefined }}>{m.toFixed(2)}×</span>
      <span>{round.status === 0 ? "taking bets" : round.status === 1 ? "in flight" : "crashed"}</span>
    </>
  );
}

function ColourLive() {
  const { round, lastResult, nowChain } = useLiveRound(GAME.COLOUR, (h) => big(h.colourRoundId), 3000);
  useFrame(round?.status === 0);
  if (!round) return <span>Waiting for the house</span>;
  const left = Math.max(0, round.lockTs - nowChain());
  return (
    <>
      <span className="readout">0:{String(Math.floor(left)).padStart(2, "0")}</span>
      <span>{lastResult ? `last draw ${lastResult.result}` : `round #${round.id}`}</span>
    </>
  );
}

export default function Lobby() {
  const { house, missing } = useHouse(10000);
  return (
    <>
      <section className="lobby-hero">
        <div>
          <h1>Six games. Every result checkable on-chain.</h1>
          <p>
            Each outcome comes from a seed the house locked in before you bet, mixed with a seed your browser picks.
            After every round you can recompute it yourself.
          </p>
        </div>
        {house && (
          <dl className="kv" style={{ justifySelf: "end", fontSize: 15 }}>
            <dt>Bets settled</dt><dd>{house.totalBets.toLocaleString()}</dd>
            <dt>Wagered</dt><dd>{fmtSol(house.totalWagered, 2)} SOL</dd>
            <dt>Paid out</dt><dd>{fmtSol(house.totalPaid, 2)} SOL</dd>
            <dt>House edge</dt><dd>{(house.edgeBps / 100).toFixed(2)}%</dd>
            <dt>Bets</dt><dd>{fmtSol(house.minBet)} to {fmtSol(house.maxBet)} SOL</dd>
          </dl>
        )}
        {missing && <p className="error">The house isn&apos;t set up on this cluster yet. Run <code>npm run setup</code> in <code>house/</code>.</p>}
      </section>

      <div className="tiles">
        <Link href="/crash" className="tile big">
          <h2>Crash</h2>
          <p>Ride a rising multiplier with everyone at the table. Cash out before it breaks.</p>
          <div className="live"><CrashLive /></div>
        </Link>
        <Link href="/colour" className="tile big">
          <h2>Colour</h2>
          <p>Green, red or violet. A fresh number is drawn every round.</p>
          <div className="live"><ColourLive /></div>
        </Link>
        <Link href="/dice" className="tile">
          <h2>Dice</h2>
          <p>Slide your odds from 1% to 98%.</p>
          <div className="live"><span className="readout" style={{ fontSize: 32 }}>49.50</span></div>
        </Link>
        <Link href="/limbo" className="tile">
          <h2>Limbo</h2>
          <p>Pick a target up to 1000×.</p>
          <div className="live"><span className="readout" style={{ fontSize: 32 }}>{fmtMult(200)}</span></div>
        </Link>
        <Link href="/plinko" className="tile">
          <h2>Plinko</h2>
          <p>Twelve rows, three risk levels.</p>
          <div className="live"><span className="readout" style={{ fontSize: 32 }}>170×</span><span>top slot, high risk</span></div>
        </Link>
        <Link href="/mines" className="tile">
          <h2>Mines</h2>
          <p>Choose tiles, dodge the mines.</p>
          <div className="live"><span className="readout" style={{ fontSize: 32 }}>5×5</span></div>
        </Link>
      </div>
      <p className="edge-note">
        Every game returns about 99% of stakes over time, so the house keeps about 1%. Results are random, and no strategy changes the odds.
        This build runs on devnet with valueless test SOL. If you want a break, pause your account from your profile.
      </p>
    </>
  );
}
