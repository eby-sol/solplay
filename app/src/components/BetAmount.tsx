"use client";
import { maxPayoutNow, useBalance, useHouse } from "@/lib/hooks";
import { fmtSol, sol } from "@/lib/program";

/** SOL amount input with quick adjust buttons. Value is in SOL (number). */
export default function BetAmount({
  value,
  onChange,
  disabled,
}: {
  value: number;
  onChange: (v: number) => void;
  disabled?: boolean;
}) {
  const { house } = useHouse();
  const balance = useBalance();
  const min = house ? sol(house.minBet) : 0.001;
  const max = house ? sol(house.maxBet) : 1;
  const clamp = (v: number) => Math.min(max, Math.max(min, Number(v.toFixed(4))));
  return (
    <div className="field">
      <label htmlFor="bet-amount">
        Bet (SOL){balance !== null && <> · balance {fmtSol(balance, 3)}</>}
      </label>
      <div className="input-row">
        <input
          id="bet-amount"
          className="input"
          type="number"
          inputMode="decimal"
          min={min}
          max={max}
          step="0.001"
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(Number(e.target.value))}
          onBlur={() => onChange(clamp(value || min))}
        />
        <button type="button" className="mini-btn" disabled={disabled} onClick={() => onChange(clamp(value / 2))}>
          ½
        </button>
        <button type="button" className="mini-btn" disabled={disabled} onClick={() => onChange(clamp(value * 2))}>
          2×
        </button>
      </div>
      {house && (
        <span className="hint" style={{ marginTop: 0 }}>
          Max win per bet right now: {fmtSol(maxPayoutNow(house) > 0n ? maxPayoutNow(house) : 0n, 3)} SOL
        </span>
      )}
    </div>
  );
}
