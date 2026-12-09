"use client";
import { useCallback, useEffect, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import BetAmount from "@/components/BetAmount";
import PlayButton from "@/components/PlayButton";
import { COLOUR, GAME, colourPayout, colourWins } from "@/lib/fairness";
import { useFrame, useHouse, useLiveRound } from "@/lib/hooks";
import { big, bn, fmtSol, friendlyError, pdas, playerPrelude, toLamports, useProgram, useSender } from "@/lib/program";

/** Background for a result number: 0 = red/violet, 5 = green/violet. */
function numberFill(n: number) {
  if (n === 0) return "linear-gradient(135deg, var(--coral) 50%, var(--violet) 50%)";
  if (n === 5) return "linear-gradient(135deg, var(--jade) 50%, var(--violet) 50%)";
  return n % 2 ? "var(--jade)" : "var(--coral)";
}

const LABEL: Record<number, string> = {
  [COLOUR.GREEN]: "Green",
  [COLOUR.RED]: "Red",
  [COLOUR.VIOLET]: "Violet",
  [COLOUR.BIG]: "Big",
  [COLOUR.SMALL]: "Small",
};
const selLabel = (s: number) => LABEL[s] ?? `Number ${s - COLOUR.NUMBER_BASE}`;

interface MyBet {
  pk: PublicKey;
  sel: number;
  amount: bigint;
}

export default function ColourPage() {
  const program = useProgram();
  const send = useSender();
  const { publicKey } = useWallet();
  const { house } = useHouse();
  const edge = house?.edgeBps ?? 100;
  const { round, lastResult, nowChain } = useLiveRound(GAME.COLOUR, (h) => big(h.colourRoundId), 1500);
  const [amount, setAmount] = useState(0.01);
  const [sel, setSel] = useState<number>(COLOUR.GREEN);
  const [phase, setPhase] = useState("idle");
  const [error, setError] = useState<string | null>(null);
  const [mine, setMine] = useState<MyBet[]>([]);
  const [results, setResults] = useState<{ id: bigint; n: number }[]>([]);
  const [settledView, setSettledView] = useState<{ id: bigint; n: number; bets: MyBet[] } | null>(null);
  useFrame(round?.status === 0);

  const loadMine = useCallback(async () => {
    if (!publicKey || !round) return setMine([]);
    try {
      const all = await program.account.roundBet.all([
        { memcmp: { offset: 8, bytes: publicKey.toBase58() } },
        { memcmp: { offset: 40, bytes: round.pk.toBase58() } },
      ]);
      setMine(all.map((b) => ({ pk: b.publicKey, sel: b.account.selection, amount: big(b.account.amount) })));
    } catch {}
  }, [program, publicKey, round?.pk.toBase58()]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    loadMine();
  }, [loadMine]);

  useEffect(() => {
    if (!lastResult) return;
    const n = Number(lastResult.result);
    setResults((r) => [{ id: lastResult.id, n }, ...r.filter((x) => x.id !== lastResult.id)].slice(0, 20));
    setSettledView((prev) => (prev?.id === lastResult.id ? prev : { id: lastResult.id, n, bets: mine }));
  }, [lastResult]); // eslint-disable-line react-hooks/exhaustive-deps

  const now = nowChain();
  const secsLeft = round ? Math.max(0, round.lockTs - now) : 0;
  const open = round?.status === 0 && secsLeft > 4; // time for wallet approval

  const place = async () => {
    if (!publicKey || !round) return;
    setError(null);
    try {
      setPhase("signing");
      const { ixs, nonce } = await playerPrelude(program, publicKey);
      ixs.push(
        await program.methods
          .placeRoundBet(sel, bn(0), bn(toLamports(amount)))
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
      await loadMine();
      setPhase("idle");
    } catch (e) {
      setError(friendlyError(e));
      setPhase("idle");
    }
  };

  const payoutFor = (s: number) => colourPayout(toLamports(amount), s, edge);
  const multFor = (s: number) => Number(colourPayout(10_000n, s, edge)) / 10_000;

  return (
    <>
      <h1 className="game-title">Colour</h1>
      <p className="game-sub">
        A number from 0 to 9 is drawn each round. Back a colour, big or small, or a single number. 0 counts as red and violet, 5 as green and violet.
      </p>
      <div className="game-layout">
        <section className="panel controls">
          <BetAmount value={amount} onChange={setAmount} disabled={phase !== "idle"} />
          <div className="colour-picks" role="group" aria-label="Colour">
            {[COLOUR.GREEN, COLOUR.VIOLET, COLOUR.RED].map((s) => (
              <button key={s} className={"colour-btn " + (s === COLOUR.GREEN ? "c-green" : s === COLOUR.RED ? "c-red" : "c-violet")} aria-pressed={sel === s} onClick={() => setSel(s)}>
                {LABEL[s]}
                <small>{multFor(s).toFixed(2)}×</small>
              </button>
            ))}
          </div>
          <div className="colour-picks" style={{ gridTemplateColumns: "1fr 1fr", marginTop: 0 }} role="group" aria-label="Big or small">
            {[COLOUR.SMALL, COLOUR.BIG].map((s) => (
              <button key={s} className="colour-btn c-plain" aria-pressed={sel === s} onClick={() => setSel(s)}>
                {LABEL[s]} <small>{s === COLOUR.BIG ? "5–9" : "0–4"} · {multFor(s).toFixed(2)}×</small>
              </button>
            ))}
          </div>
          <div className="num-grid" role="group" aria-label="Number">
            {Array.from({ length: 10 }, (_, n) => (
              <button key={n} className="num-ball" style={{ background: numberFill(n) }} aria-pressed={sel === COLOUR.NUMBER_BASE + n} aria-label={`Number ${n}`} onClick={() => setSel(COLOUR.NUMBER_BASE + n)}>
                {n}
              </button>
            ))}
          </div>
          <div style={{ height: 16 }} />
          <div className="stat-line"><span>Backing</span><b>{selLabel(sel)}</b></div>
          <div className="stat-line"><span>Win pays</span><b>{fmtSol(payoutFor(sel))} SOL</b></div>
          <div style={{ height: 12 }} />
          <PlayButton phase={phase} label={open ? `Bet on ${selLabel(sel)}` : "Betting opens next round"} disabled={!open} onClick={place} />
          {error && <div className="error" role="alert">{error}</div>}
        </section>

        <section className="panel">
          <p className="hint" style={{ marginTop: 0 }}>Round #{round?.id.toString() ?? "–"}</p>
          <div className="readout timer" role="timer" aria-live="off" style={{ color: secsLeft < 5 && round?.status === 0 ? "var(--coral)" : undefined }}>
            {!round ? "0:––" : round.status === 0 ? `0:${String(Math.floor(secsLeft)).padStart(2, "0")}` : "Drawing"}
          </div>
          <p className="hint">{round ? `${round.bets} bet${round.bets === 1 ? "" : "s"} · ${fmtSol(round.pool, 3)} SOL in the pool` : "Connecting to the table"}</p>

          {mine.length > 0 && (
            <div style={{ marginTop: 16 }}>
              {mine.map((b) => (
                <div key={b.pk.toBase58()} className="stat-line"><span>Your bet on {selLabel(b.sel)}</span><b>{fmtSol(b.amount)} SOL</b></div>
              ))}
            </div>
          )}

          {settledView && (
            <div style={{ marginTop: 24, display: "flex", gap: 16, alignItems: "center" }} aria-live="polite">
              <div className="result-dot" style={{ width: 64, height: 64, fontSize: 28, background: numberFill(settledView.n), fontFamily: "var(--display)" }}>{settledView.n}</div>
              <div>
                <div>Round #{settledView.id.toString()} drew {settledView.n}</div>
                {settledView.bets.map((b) => (
                  <div key={b.pk.toBase58()} className={colourWins(b.sel, settledView.n) ? "win" : "loss"}>
                    {selLabel(b.sel)}: {colourWins(b.sel, settledView.n) ? `won ${fmtSol(colourPayout(b.amount, b.sel, edge))} SOL` : "lost"}
                  </div>
                ))}
              </div>
            </div>
          )}

          <h2 style={{ fontSize: 18, marginTop: 28 }}>Recent draws</h2>
          {results.length ? (
            <div className="result-row">
              {results.map((r) => (
                <div key={r.id.toString()} className="result-dot" style={{ background: numberFill(r.n) }} title={`Round #${r.id}`}>{r.n}</div>
              ))}
            </div>
          ) : (
            <p className="hint">Draws you watch appear here.</p>
          )}
        </section>
      </div>
    </>
  );
}
