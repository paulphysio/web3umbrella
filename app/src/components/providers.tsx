"use client";

import { useMemo, type ReactNode } from "react";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { RPC_URL } from "@/lib/config";

export default function Providers({ children }: { children: ReactNode }) {
  // No explicit adapters: every installed Wallet Standard wallet (Phantom, Solflare,
  // Backpack, ...) is detected automatically, and Solana Mobile Wallet Adapter is added
  // on Android. autoConnect is off so nothing can hang in "connecting" on page load.
  const wallets = useMemo(() => [], []);
  return (
    <ConnectionProvider endpoint={RPC_URL} config={{ commitment: "confirmed" }}>
      <WalletProvider wallets={wallets} autoConnect={false}>
        {children}
      </WalletProvider>
    </ConnectionProvider>
  );
}
