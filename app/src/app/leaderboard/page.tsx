"use client";
import { useEffect, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { PublicKey } from "@solana/web3.js";
import { big, fmtMult, fmtSol, short, useProgram } from "@/lib/program";

interface Row {
  owner: PublicKey;
  bets: bigint;
  wins: bigint;
  wagered: bigint;
  paidOut: bigint;
  best: bigint;
}
const SORTS = {
  profit: { label: "Profit", key: (r: Row) => r.paidOut - r.wagered },
  wagered: { label: "Wagered", key: (r: Row) => r.wagered },
  best: { label: "Best multiplier", key: (r: Row) => r.best },
} as const;
type SortKey = keyof typeof SORTS;

export default function Leaderboard() {
  const program = useProgram();
  const { publicKey } = useWallet();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [sort, setSort] = useState<SortKey>("profit");

  useEffect(() => {
    program.account.playerState
      .all()
      .then((all) =>
        setRows(
          all
            .map((a) => ({
              owner: a.account.owner,
              bets: big(a.account.bets),
              wins: big(a.account.wins),
              wagered: big(a.account.wagered),
              paidOut: big(a.account.paidOut),
              best: big(a.account.bestMultX100),
            }))
            .filter((r) => r.bets > 0n),
        ),
      )
      .catch(() => setRows([]));
  }, [program]);

  const sorted = rows ? [...rows].sort((a, b) => (SORTS[sort].key(b) > SORTS[sort].key(a) ? 1 : -1)).slice(0, 50) : [];

  return (
    <>
      <h1 className="game-title">Leaderboard</h1>
      <p className="game-sub">Read straight from player accounts on devnet.</p>
      <div className="seg" role="group" style={{ maxWidth: 480, marginBottom: 20 }}>
        {(Object.keys(SORTS) as SortKey[]).map((k) => (
          <button key={k} aria-pressed={sort === k} onClick={() => setSort(k)}>{SORTS[k].label}</button>
        ))}
      </div>
      <section className="panel">
        {rows === null ? (
          <p className="hint">Loading players</p>
        ) : sorted.length === 0 ? (
          <p className="hint">No settled bets yet. Play a round and you&apos;re on the board.</p>
        ) : (
          <table className="history">
            <thead>
              <tr><th>#</th><th>Player</th><th>Bets</th><th>Wagered</th><th>Profit</th><th>Best</th></tr>
            </thead>
            <tbody>
              {sorted.map((r, i) => {
                const profit = r.paidOut - r.wagered;
                return (
                  <tr key={r.owner.toBase58()} style={publicKey?.equals(r.owner) ? { color: "var(--gold)" } : undefined}>
                    <td>{i + 1}</td>
                    <td>{short(r.owner)}{publicKey?.equals(r.owner) ? " (you)" : ""}</td>
                    <td>{r.bets.toString()}</td>
                    <td>{fmtSol(r.wagered, 3)}</td>
                    <td className={profit >= 0n ? "win" : "loss"}>{profit >= 0n ? "+" : "−"}{fmtSol(profit < 0n ? -profit : profit, 3)}</td>
                    <td>{fmtMult(r.best)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
