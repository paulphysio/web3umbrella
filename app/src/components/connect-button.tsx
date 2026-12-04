"use client";

import { useState, useSyncExternalStore } from "react";
import { useWallet, type Wallet } from "@solana/wallet-adapter-react";
import { WalletReadyState, type WalletName } from "@solana/wallet-adapter-base";
import { AnimatePresence, motion } from "framer-motion";

const CONNECT_TIMEOUT_MS = 60_000;

const INSTALL_LINKS = [
  { name: "Phantom", url: "https://phantom.com/download" },
  { name: "Solflare", url: "https://solflare.com/download" },
  { name: "Backpack", url: "https://backpack.app/downloads" },
];

const subscribeNoop = () => () => {};
/** true only in the browser after hydration, so wallet UI never mismatches the server HTML. */
const useMounted = () => useSyncExternalStore(subscribeNoop, () => true, () => false);

const isUsable = (w: Wallet) =>
  w.readyState === WalletReadyState.Installed || w.readyState === WalletReadyState.Loadable;

const short = (s: string) => `${s.slice(0, 4)}…${s.slice(-4)}`;

/**
 * Connect flow built directly on the wallet adapter (no library modal, no auto-connect):
 * pick an installed wallet -> approve in the wallet -> connected. Times out and can be cancelled.
 */
export function ConnectButton() {
  const mounted = useMounted();
  const { wallets, select, publicKey, wallet, disconnect } = useWallet();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);

  const installed = wallets.filter(isUsable);

  async function connectTo(w: Wallet) {
    setError(null);
    setPending(w.adapter.name);
    select(w.adapter.name as WalletName);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        w.adapter.connect(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")), CONNECT_TIMEOUT_MS);
        }),
      ]);
      setOpen(false);
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      setError(
        msg === "timeout"
          ? `${w.adapter.name} didn't respond. Open the extension, unlock it, and try again.`
          : /reject|denied|cancel/i.test(msg)
          ? "Connection cancelled in the wallet."
          : `Couldn't connect: ${msg}`
      );
      w.adapter.disconnect().catch(() => {});
    } finally {
      clearTimeout(timer);
      setPending(null);
    }
  }

  function cancel() {
    wallets.find((w) => w.adapter.name === pending)?.adapter.disconnect().catch(() => {});
    setPending(null);
  }

  if (!mounted) return <div className="h-10 w-36 rounded-2xl bg-slate-900/40" />;

  if (publicKey) {
    return (
      <div className="relative">
        <button
          onClick={() => setMenu(!menu)}
          className="flex h-10 items-center gap-2 rounded-2xl bg-slate-900/85 px-4 text-sm font-medium text-white"
        >
          {wallet?.adapter.icon && <img src={wallet.adapter.icon} alt="" className="h-5 w-5 rounded" />}
          {short(publicKey.toBase58())}
        </button>
        {menu && (
          <div className="absolute right-0 top-12 z-20 w-44 rounded-2xl bg-white p-1 text-sm shadow-xl">
            <button
              onClick={() => navigator.clipboard.writeText(publicKey.toBase58()).then(() => setMenu(false))}
              className="w-full rounded-xl px-3 py-2 text-left text-slate-700 hover:bg-slate-100"
            >
              Copy address
            </button>
            <button
              onClick={() => {
                setMenu(false);
                disconnect().catch(() => {});
              }}
              className="w-full rounded-xl px-3 py-2 text-left text-red-600 hover:bg-red-50"
            >
              Disconnect
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <>
      <button
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
        className="h-10 rounded-2xl bg-slate-900/85 px-4 text-sm font-semibold text-white hover:bg-slate-900"
      >
        Connect wallet
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50 p-4 sm:items-center"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => !pending && setOpen(false)}
          >
            <motion.div
              role="dialog"
              aria-label="Connect a wallet"
              className="w-full max-w-sm rounded-3xl bg-white p-5 shadow-2xl"
              initial={{ y: 40 }}
              animate={{ y: 0 }}
              exit={{ y: 40 }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-semibold text-slate-900">Connect a wallet</h2>
                <button
                  onClick={() => (pending ? cancel() : setOpen(false))}
                  className="text-slate-400 hover:text-slate-700"
                  aria-label="Close"
                >
                  ✕
                </button>
              </div>

              {installed.length > 0 ? (
                <ul className="mt-4 space-y-2">
                  {installed.map((w) => (
                    <li key={w.adapter.name}>
                      <button
                        disabled={!!pending}
                        onClick={() => connectTo(w)}
                        className="flex w-full items-center gap-3 rounded-2xl border border-slate-200 px-4 py-3 text-left hover:border-sky-400 hover:bg-sky-50 disabled:opacity-60"
                      >
                        <img src={w.adapter.icon} alt="" className="h-8 w-8 rounded-lg" />
                        <span className="flex-1 font-medium text-slate-900">{w.adapter.name}</span>
                        <span className="text-xs text-slate-500">
                          {pending === w.adapter.name ? "Approve in wallet…" : "Detected"}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="mt-4 text-sm text-slate-600">
                  <p>No Solana wallet found in this browser. Install one, then refresh this page:</p>
                  <div className="mt-3 grid grid-cols-3 gap-2">
                    {INSTALL_LINKS.map((l) => (
                      <a
                        key={l.name}
                        href={l.url}
                        target="_blank"
                        rel="noreferrer"
                        className="rounded-xl border border-slate-200 px-2 py-2 text-center font-medium text-slate-800 hover:border-sky-400"
                      >
                        {l.name}
                      </a>
                    ))}
                  </div>
                  <p className="mt-3 text-xs text-slate-500">
                    Already installed? Make sure the extension is allowed on this site and unlocked.
                  </p>
                </div>
              )}

              {pending && (
                <div className="mt-4 flex items-center justify-between rounded-2xl bg-sky-50 px-4 py-3 text-sm text-sky-900">
                  <span>Check {pending} to approve the connection.</span>
                  <button onClick={cancel} className="font-semibold text-sky-700 hover:underline">
                    Cancel
                  </button>
                </div>
              )}
              {error && <p className="mt-4 rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
              <p className="mt-4 text-center text-xs text-slate-500">
                Umbrella runs on Solana devnet. Switch your wallet to devnet (testnet mode).
              </p>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
