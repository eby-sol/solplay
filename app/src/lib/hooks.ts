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

/** House config + vault liquidity, refreshed every few seconds. */
export function useHouse(intervalMs = 5000) {
  const program = useProgram();
  const [house, setHouse] = useState<HouseInfo | null>(null);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    let live = true;
    const load = async () => {
      try {
        const h = await program.account.house.fetchNullable(pdas.house());
        if (!h) {
          if (live) setMissing(true);
          return;
        }
        const vault = await program.provider.connection.getBalance(pdas.vault());
        const rent = 890_880;
        if (!live) return;
        setMissing(false);
        setHouse({
          edgeBps: h.edgeBps,
          minBet: big(h.minBet),
          maxBet: big(h.maxBet),
          maxPayoutBps: h.maxPayoutBps,
          reserved: big(h.reserved),
          vaultFree: BigInt(Math.max(0, vault - rent)),
          paused: h.paused,
          crashRoundId: big(h.crashRoundId),
          colourRoundId: big(h.colourRoundId),
          totalBets: big(h.totalBets),
          totalWagered: big(h.totalWagered),
          totalPaid: big(h.totalPaid),
          crashBettingSecs: h.crashBettingSecs,
          colourBettingSecs: h.colourBettingSecs,
          betTimeoutSlots: Number(h.betTimeoutSlots),
        });
      } catch {
        /* RPC hiccup: keep last value */
      }
    };
    load();
    const t = setInterval(load, intervalMs);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [program, intervalMs]);
  return { house, missing };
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
    const t = setInterval(load, 15000);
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
export function useLiveRound(game: number, idOf: (h: any) => bigint, pollMs = 700) {
  const program = useProgram();
  const [round, setRound] = useState<RoundView | null>(null);
  const [slot, setSlot] = useState<{ slot: number; at: number }>({ slot: 0, at: 0 });
  const [chainNow, setChainNow] = useState<{ ts: number; at: number }>({ ts: 0, at: 0 });
  const lastRevealed = useRef<RoundView | null>(null);
  const [lastResult, setLastResult] = useState<RoundView | null>(null);

  useEffect(() => {
    let live = true;
    const conn = program.provider.connection;
    const tick = async () => {
      try {
        const h = await program.account.house.fetch(pdas.house());
        const id = idOf(h);
        if (id === 0n) return;
        const pk = pdas.round(game, id);
        const [r, s] = await Promise.all([program.account.round.fetchNullable(pk), conn.getSlot("processed")]);
        if (!live) return;
        setSlot({ slot: s, at: performance.now() });
        if (!r) return; // closed between polls; next round opens momentarily
        const view: RoundView = {
          pk,
          id,
          status: r.status,
          lockTs: Number(r.lockTs),
          startSlot: Number(r.startSlot),
          result: big(r.result),
          serverSeed: Uint8Array.from(r.serverSeed),
          seedIndex: big(r.seedIndex),
          edgeBps: r.edgeBps,
          bets: r.bets,
          pool: big(r.pool),
        };
        if (view.status === 2 && lastRevealed.current?.id !== view.id) {
          lastRevealed.current = view;
          setLastResult(view);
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
    const b = setInterval(clockTick, 4000);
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
