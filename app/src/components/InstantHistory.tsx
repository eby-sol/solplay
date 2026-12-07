"use client";
import { Fragment, useState } from "react";
import type { InstantResult } from "@/lib/instant";
import { fmtSol, hex, short } from "@/lib/program";

export default function InstantHistory({
  items,
  describe,
}: {
  items: InstantResult[];
  describe: (r: InstantResult) => string;
}) {
  const [open, setOpen] = useState<string | null>(null);
  if (!items.length) {
    return <p className="hint">Your bets from this session show up here, each with its proof.</p>;
  }
  return (
    <table className="history">
      <thead>
        <tr>
          <th>Result</th>
          <th>Bet</th>
          <th>Payout</th>
          <th>Proof</th>
        </tr>
      </thead>
      <tbody>
        {items.map((r) => {
          const key = r.bet.toBase58();
          const profit = r.payout > r.amount;
          return (
            <Fragment key={key}>
              <tr>
                <td>{describe(r)}</td>
                <td>{fmtSol(r.amount)}</td>
                <td className={profit ? "win" : r.payout === 0n ? "loss" : undefined}>{fmtSol(r.payout)}</td>
                <td>
                  <button className="link-btn" onClick={() => setOpen(open === key ? null : key)}>
                    {r.verified ? "Verified" : "Mismatch"}
                  </button>
                </td>
              </tr>
              {open === key && (
                <tr>
                  <td colSpan={4}>
                    <dl className="kv">
                      <dt>Bet account</dt>
                      <dd>{short(r.bet)}</dd>
                      <dt>Seed #</dt>
                      <dd>{r.seedIndex.toString()}</dd>
                      <dt>Server seed</dt>
                      <dd>{hex(r.serverSeed)}</dd>
                      <dt>Your seed</dt>
                      <dd>{hex(r.clientSeed)}</dd>
                      <dt>Hash</dt>
                      <dd>{hex(r.rawHash)}</dd>
                      <dt>Check</dt>
                      <dd className={r.verified ? "verified" : "loss"}>
                        {r.verified
                          ? "Your browser recomputed this result and it matches what the program paid."
                          : "The recomputed result differs from the on-chain result."}
                      </dd>
                    </dl>
                  </td>
                </tr>
              )}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
}
