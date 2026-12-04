"use client";

import dynamic from "next/dynamic";
import { useSyncExternalStore } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { WalletReadyState } from "@solana/wallet-adapter-base";

// The wallet button depends on browser-only state (installed extensions, the last
// wallet in localStorage), so it renders only in the browser to avoid hydration mismatches.
const WalletMultiButton = dynamic(
  () => import("@solana/wallet-adapter-react-ui").then((m) => m.WalletMultiButton),
  { ssr: false, loading: () => <div className="h-10 w-36 rounded-[14px] bg-slate-900/40" /> }
);

export function ConnectButton() {
  return (
    <WalletMultiButton
      style={{ height: 40, borderRadius: 14, background: "rgba(15,23,42,0.85)", fontSize: 14 }}
    />
  );
}

const subscribeNoop = () => () => {};
/** true only in the browser after hydration; false during server render. */
const useMounted = () => useSyncExternalStore(subscribeNoop, () => true, () => false);

/** Shown when no wallet extension has injected itself into this page. */
export function NoWalletHint() {
  const mounted = useMounted();
  const { wallets, connected } = useWallet();
  const detected = wallets.some(
    (w) => w.readyState === WalletReadyState.Installed || w.readyState === WalletReadyState.Loadable
  );
  if (!mounted || connected || detected || wallets.length === 0) return null;
  return (
    <div className="rounded-2xl bg-white/90 p-4 text-sm text-slate-700 shadow-lg">
      <p className="font-semibold text-slate-900">No wallet found in this browser tab</p>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        <li>
          Open this page in the browser where Phantom is installed (Chrome, Brave, Edge). Editor preview
          windows cannot run wallet extensions.
        </li>
        <li>In the browser&apos;s extension settings, set Phantom&apos;s site access to &quot;On all sites&quot;.</li>
        <li>Unlock Phantom, then refresh this page.</li>
      </ul>
    </div>
  );
}
