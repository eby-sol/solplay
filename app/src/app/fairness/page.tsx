"use client";
import { Fragment, useEffect, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import {
  GAME,
  colourNumber,
  crashPointX100,
  hash,
  instantHash,
  instantOutcome,
  roundHash,
} from "@/lib/fairness";
import { big, hex, pdas, useProgram } from "@/lib/program";

const STREAMS = ["Instant games", "Crash", "Colour"];
const fromHex = (s: string) => {
  const clean = s.trim().replace(/^0x/, "");
  if (!/^[0-9a-fA-F]{64}$/.test(clean)) throw new Error("Seeds are 64 hex characters");
  return Uint8Array.from(clean.match(/../g)!.map((b) => parseInt(b, 16)));
};

export default function Fairness() {
  const program = useProgram();
  const [chains, setChains] = useState<any[]>([]);
  const [game, setGame] = useState<number>(GAME.DICE);
  const [server, setServer] = useState("");
  const [client, setClient] = useState("");
  const [account, setAccount] = useState("");
  const [a, setA] = useState(4950);
  const [b, setB] = useState(0);
  const [edge, setEdge] = useState(100);
  const [out, setOut] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([0, 1, 2].map((s) => program.account.seedChain.fetchNullable(pdas.chain(s))))
      .then(setChains)
      .catch(() => {});
  }, [program]);

  const verify = () => {
    try {
      const s = fromHex(server);
      const acct = new PublicKey(account.trim()).toBytes();
      if (game === GAME.CRASH) {
        setOut(`Crash point: ${(Number(crashPointX100(roundHash(s, acct), edge)) / 100).toFixed(2)}×`);
      } else if (game === GAME.COLOUR) {
        setOut(`Number drawn: ${colourNumber(roundHash(s, acct))}`);
      } else {
        const h = instantHash(s, fromHex(client), acct);
        const r = instantOutcome(game, a, b, 1_000_000_000n, edge, h);
        const label = game === GAME.DICE ? `Roll ${(Number(r.outcome) / 100).toFixed(2)}`
          : game === GAME.LIMBO ? `Result ${(Number(r.outcome) / 100).toFixed(2)}×`
          : game === GAME.PLINKO ? `Slot ${r.outcome}`
          : `Mine layout bitmask ${r.outcome}`;
        setOut(`${label}. A 1 SOL bet would pay ${(Number(r.payout) / 1e9).toFixed(6)} SOL.`);
      }
    } catch (e) {
      setOut(String((e as Error).message));
    }
  };
  const isRound = game === GAME.CRASH || game === GAME.COLOUR;

  return (
    <>
      <h1 className="game-title">How fairness works</h1>
      <div className="two-col">
        <div className="prose">
          <p>
            The house can&apos;t pick results after you bet, and you can check every one. Here&apos;s how.
          </p>
          <h2>Seeds locked in advance</h2>
          <p>
            The house generates a long chain of secret seeds, each the SHA-256 hash of the next. It publishes only the
            final hash on-chain. Each bet or round is bound to the next unused seed the moment it is created.
          </p>
          <p>
            To settle, the house must reveal that seed, and the program checks that its hash equals the previously
            revealed value. A different seed would fail the check, so the outcome was fixed before you bet.
          </p>
          <h2>Your seed counts too</h2>
          <p>
            For Dice, Limbo, Plinko and Mines your browser adds its own random seed. The result is
            <code>sha256(server seed ‖ your seed ‖ bet address)</code>. Crash and Colour use
            <code>sha256(server seed ‖ round address)</code>, since everyone shares the round.
          </p>
          <h2>If the house goes quiet</h2>
          <p>
            Seeds must be revealed in order, so the house can&apos;t skip a bet it would lose without freezing every
            bet after it. If a bet isn&apos;t settled within about ten minutes, you can refund your stake from your profile.
          </p>
          <h2>Current commitments</h2>
          <dl className="kv">
            {chains.map((c, i) =>
              c ? (
                <Fragment key={i}>
                  <dt>{STREAMS[i]}</dt>
                  <dd>chain #{c.chainId}, {big(c.revealedIndex).toString()} of {(big(c.startIndex) + big(c.len)).toString()} seeds used<br />commit {hex(c.commit).slice(0, 24)}…</dd>
                </Fragment>
              ) : null,
            )}
          </dl>
        </div>

        <section className="panel">
          <h2 style={{ marginTop: 0, fontSize: 20 }}>Verify a result</h2>
          <div className="field">
            <label htmlFor="g">Game</label>
            <select id="g" className="input" value={game} onChange={(e) => setGame(Number(e.target.value))}>
              <option value={GAME.DICE}>Dice</option>
              <option value={GAME.LIMBO}>Limbo</option>
              <option value={GAME.PLINKO}>Plinko</option>
              <option value={GAME.MINES}>Mines</option>
              <option value={GAME.CRASH}>Crash</option>
              <option value={GAME.COLOUR}>Colour</option>
            </select>
          </div>
          <div className="field"><label htmlFor="s">Server seed (hex)</label><input id="s" className="input" value={server} onChange={(e) => setServer(e.target.value)} /></div>
          {!isRound && (
            <div className="field"><label htmlFor="c">Your seed (hex)</label><input id="c" className="input" value={client} onChange={(e) => setClient(e.target.value)} /></div>
          )}
          <div className="field"><label htmlFor="acc">{isRound ? "Round address" : "Bet address"}</label><input id="acc" className="input" value={account} onChange={(e) => setAccount(e.target.value)} /></div>
          {!isRound && (
            <div className="input-row">
              <div className="field" style={{ flex: 1 }}>
                <label htmlFor="pa">{game === GAME.DICE ? "Chance (bps)" : game === GAME.LIMBO ? "Target ×100" : game === GAME.PLINKO ? "Risk 0–2" : "Mines"}</label>
                <input id="pa" className="input" type="number" value={a} onChange={(e) => setA(Number(e.target.value))} />
              </div>
              <div className="field" style={{ flex: 1 }}>
                <label htmlFor="pb">{game === GAME.DICE ? "Over = 1" : game === GAME.MINES ? "Picked bitmask" : "Unused"}</label>
                <input id="pb" className="input" type="number" value={b} onChange={(e) => setB(Number(e.target.value))} />
              </div>
            </div>
          )}
          <div className="field"><label htmlFor="e">House edge (bps)</label><input id="e" className="input" type="number" value={edge} onChange={(e) => setEdge(Number(e.target.value))} /></div>
          <button className="play-btn" onClick={verify}>Recompute</button>
          {out && <p style={{ marginTop: 16 }} aria-live="polite">{out}</p>}
          <p className="hint">You can also check a revealed seed against the chain: sha256(seed) must equal the seed revealed before it. Example: sha256 of 32 zero bytes is {hex(hash(new Uint8Array(32))).slice(0, 16)}…</p>
        </section>
      </div>
    </>
  );
}
