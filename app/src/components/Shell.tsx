"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import dynamic from "next/dynamic";

const WalletMultiButton = dynamic(
  async () => (await import("@solana/wallet-adapter-react-ui")).WalletMultiButton,
  { ssr: false },
);

const games = [
  ["/crash", "Crash"],
  ["/colour", "Colour"],
  ["/dice", "Dice"],
  ["/limbo", "Limbo"],
  ["/plinko", "Plinko"],
  ["/mines", "Mines"],
];
const more = [
  ["/leaderboard", "Leaderboard"],
  ["/fairness", "Fairness"],
  ["/profile", "Profile"],
];

export default function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const link = ([href, label]: string[]) => (
    <Link key={href} href={href} aria-current={path === href ? "page" : undefined}>
      {label}
    </Link>
  );
  return (
    <>
      <div className="devnet-strip">
        Devnet only. Chips are free test SOL with no value. Get some at{" "}
        <a href="https://faucet.solana.com" target="_blank" rel="noreferrer">faucet.solana.com</a>
      </div>
      <header className="topbar">
        <Link href="/" className="logo">
          <span className="logo-mark" aria-hidden />
          SolPlay
        </Link>
        <nav className="nav" aria-label="Games">
          {games.map(link)}
          <span className="sep" aria-hidden />
          {more.map(link)}
        </nav>
        <WalletMultiButton />
      </header>
      <main className="page">{children}</main>
    </>
  );
}
