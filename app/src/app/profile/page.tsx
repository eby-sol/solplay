"use client";
import { useCallback, useEffect, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import PlayButton from "@/components/PlayButton";
import { useHouse } from "@/lib/hooks";
import { big, fmtMult, fmtSol, friendlyError, pdas, useProgram, useSender } from "@/lib/program";

const GAMES: Record<number, string> = { 0: "Dice", 1: "Limbo", 2: "Plinko", 3: "Mines" };
const PAUSES = [
  ["24 hours", 86_400],
  ["7 days", 604_800],
  ["30 days", 2_592_000],
] as const;

export default function Profile() {
  const program = useProgram();
  const send = useSender();
  const { publicKey } = useWallet();
  const { house } = useHouse();
  const [state, setState] = useState<any>(null);
  const [pending, setPending] = useState<{ pk: PublicKey; acc: any }[]>([]);
  const [slot, setSlot] = useState(0);
  const [msg, setMsg] = useState<string | null>(null);
  const [phase, setPhase] = useState("idle");

  const load = useCallback(async () => {
    if (!publicKey) return;
    const [ps, bets, s] = await Promise.all([
      program.account.playerState.fetchNullable(pdas.player(publicKey)),
      program.account.instantBet.all([{ memcmp: { offset: 8, bytes: publicKey.toBase58() } }]),
      program.provider.connection.getSlot(),
    ]);
    setState(ps);
    setPending(bets.filter((b) => b.account.status === 0).map((b) => ({ pk: b.publicKey, acc: b.account })));
    setSlot(s);
  }, [program, publicKey]);
  useEffect(() => {
    load().catch(() => {});
  }, [load]);

  const refund = async (pk: PublicKey) => {
    if (!publicKey) return;
    try {
      setPhase("signing");
      const ix = await program.methods
        .refundInstantBet()
        .accountsStrict({ player: publicKey, bet: pk, house: pdas.house(), vault: pdas.vault(), systemProgram: SystemProgram.programId })
        .instruction();
      await send([ix]);
      setMsg("Stake refunded.");
      await load();
    } catch (e) {
      setMsg(friendlyError(e));
    }
    setPhase("idle");
  };

  const pause = async (secs: number, label: string) => {
    if (!publicKey || !state) return;
    if (!window.confirm(`Pause betting for ${label}? This can't be shortened or undone.`)) return;
    try {
      setPhase("signing");
      const ix = await program.methods
        .selfExclude(secs)
        .accountsStrict({ player: publicKey, playerState: pdas.player(publicKey) })
        .instruction();
      await send([ix]);
      setMsg(`Betting paused for ${label}.`);
      await load();
    } catch (e) {
      setMsg(friendlyError(e));
    }
    setPhase("idle");
  };

  if (!publicKey) {
    return (
      <>
        <h1 className="game-title">Profile</h1>
        <p className="game-sub">Connect a wallet to see your stats, refund stuck bets, or pause your account.</p>
        <div style={{ maxWidth: 320 }}><PlayButton onClick={() => {}} /></div>
      </>
    );
  }

  const profit = state ? big(state.paidOut) - big(state.wagered) : 0n;
  const excludedUntil = state ? Number(state.excludedUntil) : 0;
  const timeout = house?.betTimeoutSlots ?? 1500;

  return (
    <>
      <h1 className="game-title">Profile</h1>
      <p className="game-sub">Everything here is read from your on-chain player account.</p>
      <div className="two-col">
        <section className="panel">
          <h2 style={{ marginTop: 0, fontSize: 20 }}>Your stats</h2>
          {state ? (
            <dl className="kv" style={{ fontSize: 16 }}>
              <dt>Bets settled</dt><dd>{big(state.bets).toString()}</dd>
              <dt>Wins</dt><dd>{big(state.wins).toString()}</dd>
              <dt>Wagered</dt><dd>{fmtSol(state.wagered)} SOL</dd>
              <dt>Paid out</dt><dd>{fmtSol(state.paidOut)} SOL</dd>
              <dt>Net</dt><dd className={profit >= 0n ? "win" : "loss"}>{profit >= 0n ? "+" : "−"}{fmtSol(profit < 0n ? -profit : profit)} SOL</dd>
              <dt>Best multiplier</dt><dd>{fmtMult(big(state.bestMultX100))}</dd>
            </dl>
          ) : (
            <p className="hint">No player account yet. It&apos;s created with your first bet.</p>
          )}

          <h2 style={{ fontSize: 20 }}>Unsettled bets</h2>
          {pending.length === 0 ? (
            <p className="hint">None. Bets normally settle within a few seconds.</p>
          ) : (
            <table className="history">
              <thead><tr><th>Game</th><th>Stake</th><th>Status</th></tr></thead>
              <tbody>
                {pending.map(({ pk, acc }) => {
                  const ready = slot > Number(acc.placedSlot) + timeout;
                  return (
                    <tr key={pk.toBase58()}>
                      <td>{GAMES[acc.game]}</td>
                      <td>{fmtSol(acc.amount)}</td>
                      <td>
                        {ready ? (
                          <button className="link-btn" disabled={phase !== "idle"} onClick={() => refund(pk)}>Refund stake</button>
                        ) : (
                          `refundable in ~${Math.ceil(((Number(acc.placedSlot) + timeout - slot) * 0.4) / 60)} min`
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </section>

        <section className="panel">
          <h2 style={{ marginTop: 0, fontSize: 20 }}>Take a break</h2>
          <p>
            Pause betting on this wallet. The program enforces it, so the pause can be extended but not shortened.
          </p>
          {excludedUntil * 1000 > Date.now() && (
            <p className="win">Paused until {new Date(excludedUntil * 1000).toLocaleString()}.</p>
          )}
          <div className="input-row" style={{ flexWrap: "wrap" }}>
            {PAUSES.map(([label, secs]) => (
              <button key={label} className="mini-btn" style={{ padding: "10px 14px" }} disabled={!state || phase !== "idle"} onClick={() => pause(secs, label)}>
                Pause {label}
              </button>
            ))}
          </div>
          {!state && <p className="hint">Place one bet first to create your player account.</p>}
          {msg && <p className="hint" aria-live="polite">{msg}</p>}
        </section>
      </div>
    </>
  );
}
