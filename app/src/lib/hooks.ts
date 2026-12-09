"use client";
import { useEffect, useRef, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { PublicKey } from "@solana/web3.js";
import { big, pdas, useProgram } from "./program";

export interface HouseInfo {
  edgeBps: number;
  minBet: bigint;
  maxBet: bigint;
  maxPayoutBps: number;
  reserved: bigint;
  vaultFree: bigint;
  paused: boolean;
  crashRoundId: bigint;
  colourRoundId: bigint;
  totalBets: bigint;
  totalWagered: bigint;
  totalPaid: bigint;
  crashBettingSecs: number;
  colourBettingSecs: number;
  betTimeoutSlots: number;
}

/**
 * House config + vault liquidity. One shared poll for the whole page, so many
 * components using this hook don't multiply RPC requests (public devnet RPCs
 * rate-limit hard).
 */
const houseStore: {
  value: HouseInfo | null;
  missing: boolean;
  subs: Set<() => void>;
  timer: ReturnType<typeof setInterval> | null;
} = { value: null, missing: false, subs: new Set(), timer: null };

async function loadHouse(program: ReturnType<typeof useProgram>) {
  try {
    const h = await program.account.house.fetchNullable(pdas.house());
    if (!h) {
      houseStore.missing = true;
    } else {
      const vault = await program.provider.connection.getBalance(pdas.vault());
      houseStore.missing = false;
      houseStore.value = {
        edgeBps: h.edgeBps,
        minBet: big(h.minBet),
        maxBet: big(h.maxBet),
        maxPayoutBps: h.maxPayoutBps,
        reserved: big(h.reserved),
        vaultFree: BigInt(Math.max(0, vault - 890_880)),
        paused: h.paused,
        crashRoundId: big(h.crashRoundId),
        colourRoundId: big(h.colourRoundId),
        totalBets: big(h.totalBets),
        totalWagered: big(h.totalWagered),
        totalPaid: big(h.totalPaid),
        crashBettingSecs: h.crashBettingSecs,
        colourBettingSecs: h.colourBettingSecs,
        betTimeoutSlots: Number(h.betTimeoutSlots),
      };
    }
    houseStore.subs.forEach((f) => f());
  } catch {
    /* RPC hiccup: keep last value */
  }
}

export function useHouse(_intervalMs?: number) {
  const program = useProgram();
  const [, rerender] = useState(0);
  useEffect(() => {
    const sub = () => rerender((n) => n + 1);
    houseStore.subs.add(sub);
    if (!houseStore.timer) {
      loadHouse(program);
      houseStore.timer = setInterval(() => loadHouse(program), 15_000);
    }
    return () => {
      houseStore.subs.delete(sub);
      if (houseStore.subs.size === 0 && houseStore.timer) {
        clearInterval(houseStore.timer);
        houseStore.timer = null;
      }
    };
  }, [program]);
  return { house: houseStore.value, missing: houseStore.missing };
}

/** Largest payout a single bet may have right now. */
export const maxPayoutNow = (h: HouseInfo) =>
  ((h.vaultFree - h.reserved) * BigInt(h.maxPayoutBps)) / 10_000n;

export function useBalance() {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const [lamports, setLamports] = useState<bigint | null>(null);
  useEffect(() => {
    if (!publicKey) {
      setLamports(null);
      return;
    }
    let live = true;
    const load = () =>
      connection.getBalance(publicKey).then((b) => live && setLamports(BigInt(b))).catch(() => {});
    load();
    const id = connection.onAccountChange(publicKey, (a) => live && setLamports(BigInt(a.lamports)));
    const t = setInterval(load, 30000);
    return () => {
      live = false;
      clearInterval(t);
      connection.removeAccountChangeListener(id);
    };
  }, [connection, publicKey]);
  return lamports;
}

export interface RoundView {
  pk: PublicKey;
  id: bigint;
  status: number; // 0 open, 1 running, 2 revealed
  lockTs: number;
  startSlot: number;
  result: bigint;
  serverSeed: Uint8Array;
  seedIndex: bigint;
  edgeBps: number;
  bets: number;
  pool: bigint;
}

/**
 * Follows the latest round of a game. Polls fast, and also tracks the chain's
 * slot + time so the UI can animate between polls.
 */
export function useLiveRound(game: number, idOf: (h: any) => bigint, pollMs = 1500) {
  const program = useProgram();
  const [round, setRound] = useState<RoundView | null>(null);
  const [slot, setSlot] = useState<{ slot: number; at: number }>({ slot: 0, at: 0 });
  const [chainNow, setChainNow] = useState<{ ts: number; at: number }>({ ts: 0, at: 0 });
  const lastRevealed = useRef<RoundView | null>(null);
  const [lastResult, setLastResult] = useState<RoundView | null>(null);

  useEffect(() => {
    let live = true;
    const conn = program.provider.connection;
    let id: bigint | null = null;
    const toView = (pk: PublicKey, rid: bigint, r: any): RoundView => ({
      pk,
      id: rid,
      status: r.status,
      lockTs: Number(r.lockTs),
      startSlot: Number(r.startSlot),
      result: big(r.result),
      serverSeed: Uint8Array.from(r.serverSeed),
      seedIndex: big(r.seedIndex),
      edgeBps: r.edgeBps,
      bets: r.bets,
      pool: big(r.pool),
    });
    const tick = async () => {
      try {
        // Only read the house account to (re)discover the current round id.
        if (id === null) {
          const h = await program.account.house.fetch(pdas.house());
          id = idOf(h);
          if (id === 0n) {
            id = null;
            return;
          }
        }
        const pk = pdas.round(game, id);
        const [r, s] = await Promise.all([program.account.round.fetchNullable(pk), conn.getSlot("processed")]);
        if (!live) return;
        setSlot({ slot: s, at: performance.now() });
        if (!r) {
          id = null; // closed: look the id up again next tick
          return;
        }
        const view = toView(pk, id, r);
        if (view.status === 2) {
          if (lastRevealed.current?.id !== view.id) {
            lastRevealed.current = view;
            setLastResult(view);
          }
          // the next round may already be open
          const nextPk = pdas.round(game, id + 1n);
          const next = await program.account.round.fetchNullable(nextPk);
          if (next && live) {
            id = id + 1n;
            setRound(toView(nextPk, id, next));
            return;
          }
        }
        setRound(view);
      } catch {
        /* keep last */
      }
    };
    const clockTick = async () => {
      try {
        const s = await conn.getSlot("confirmed");
        const t = await conn.getBlockTime(s);
        if (t && live) setChainNow({ ts: t, at: performance.now() });
      } catch {}
    };
    tick();
    clockTick();
    const a = setInterval(tick, pollMs);
    const b = setInterval(clockTick, 10_000);
    return () => {
      live = false;
      clearInterval(a);
      clearInterval(b);
    };
  }, [program, game, pollMs]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Chain unix time, interpolated locally between polls. */
  const nowChain = () =>
    chainNow.ts ? chainNow.ts + (performance.now() - chainNow.at) / 1000 : Date.now() / 1000;
  /** Current slot, interpolated at ~400ms per slot. */
  const nowSlot = () => (slot.slot ? slot.slot + (performance.now() - slot.at) / 400 : 0);

  return { round, lastResult, nowChain, nowSlot };
}

/** Re-render at animation-frame rate while `active`. */
export function useFrame(active: boolean) {
  const [, set] = useState(0);
  useEffect(() => {
    if (!active) return;
    let id = 0;
    const loop = () => {
      set((n) => n + 1);
      id = requestAnimationFrame(loop);
    };
    id = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(id);
  }, [active]);
}
