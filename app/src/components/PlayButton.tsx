"use client";
import { useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";

const labels: Record<string, string> = {
  signing: "Approve in your wallet",
  waiting: "Revealing result",
};

export default function PlayButton({
  phase,
  label = "Place bet",
  disabled,
  onClick,
  className,
}: {
  phase?: string;
  label?: string;
  disabled?: boolean;
  onClick: () => void;
  className?: string;
}) {
  const { publicKey } = useWallet();
  const { setVisible } = useWalletModal();
  if (!publicKey) {
    return (
      <button className={"play-btn " + (className ?? "")} onClick={() => setVisible(true)}>
        Connect wallet to play
      </button>
    );
  }
  const busy = phase === "signing" || phase === "waiting";
  return (
    <button className={"play-btn " + (className ?? "")} disabled={disabled || busy} onClick={onClick} aria-busy={busy}>
      {busy ? labels[phase!] : label}
    </button>
  );
}
