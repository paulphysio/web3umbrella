"use client";

import { useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { ConnectButton } from "./connect-button";
import { AnimatePresence, motion } from "framer-motion";
import { Sky, UmbrellaIcon } from "./sky";
import { CoverCard } from "./cover-card";
import { MyUmbrellas } from "./my-umbrellas";
import { SellCard } from "./sell-card";
import { tokenBalance, useBalances, useNow, usePrices, useUmbrellas } from "@/hooks/data";
import { useSend } from "@/hooks/use-send";
import { explorerTx } from "@/lib/config";
import { usd } from "@/lib/format";
import type { UmbrellaMarket } from "@/lib/umbrella";

export default function App() {
  const now = useNow();
  const { publicKey } = useWallet();
  const prices = usePrices();
  const umbrellas = useUmbrellas();
  const balances = useBalances();
  const sender = useSend();
  const [funding, setFunding] = useState(false);
  const [faucetMsg, setFaucetMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const all = umbrellas.data ?? [];
  const solPrice = prices.data?.SOL?.price;

  // The soonest-expiring open round for SOL drives the main card.
  const open = now ? all.filter((m) => m.asset === "SOL" && !m.resolved && m.endTs > now + 30) : [];
  const nextEnd = open.length ? Math.min(...open.map((m) => m.endTs)) : null;
  const round = open.filter((m) => m.endTs === nextEnd);

  const solBag = (balances.data?.sol ?? 0) * (solPrice ?? 0);
  const usdcBal = balances.data?.usdc ?? 0;

  // Weather: the umbrella you hold that is closest to triggering, else the shallowest open line.
  const held = all.filter((m) => tokenBalance(balances.data, m.yesMint) > 0n);
  const raining = held.some((m) => m.resolved && m.crashed);
  const watch = (held.filter((m) => !m.resolved).length ? held.filter((m) => !m.resolved) : round)[0];
  const risk = watch && solPrice ? riskOf(watch, solPrice) : 0;

  const refreshAll = () => {
    balances.refresh();
    umbrellas.refresh();
  };

  const getFunds = async () => {
    if (!publicKey) {
      setFaucetMsg({ ok: false, text: "Connect your wallet first." });
      return;
    }
    setFunding(true);
    setFaucetMsg(null);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 90_000);
    try {
      const r = await fetch("/api/faucet", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ wallet: publicKey.toBase58() }),
        signal: ctrl.signal,
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `Faucet failed (HTTP ${r.status})`);
      setFaucetMsg({ ok: true, text: "1,000 test USDC sent. It shows up in a few seconds." });
      balances.refresh();
      setTimeout(balances.refresh, 4000);
    } catch (e) {
      const err = e as Error;
      console.error("faucet", err);
      setFaucetMsg({
        ok: false,
        text: err.name === "AbortError" ? "Devnet is slow right now. Try again in a minute." : err.message,
      });
    } finally {
      clearTimeout(timer);
      setFunding(false);
    }
  };

  return (
    <>
      <Sky risk={risk} raining={raining} />
      <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col gap-5 px-4 pb-16 pt-5">
        <header className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-white drop-shadow">
            <UmbrellaIcon />
            <span className="text-xl font-semibold tracking-tight">Umbrella</span>
          </div>
          <ConnectButton />
        </header>

        <section className="pt-6 text-white drop-shadow-sm">
          <p className="text-sm uppercase tracking-widest text-white/80">SOL now · Pyth</p>
          <p className="text-5xl font-semibold tabular-nums">{solPrice ? usd(solPrice) : "…"}</p>
          {!publicKey ? (
            <p className="mt-4 text-lg leading-snug text-white/95">
              One tap protection for a bad crypto week. Pick a drop, see the price, get paid automatically if it
              happens.
            </p>
          ) : (
            <div className="mt-5 rounded-3xl bg-white/20 p-4 backdrop-blur">
              <p className="text-sm text-white/85">Your bag</p>
              <p className="text-3xl font-semibold tabular-nums">{usd(solBag + usdcBal)}</p>
              <p className="mt-1 text-sm text-white/85">
                {(balances.data?.sol ?? 0).toFixed(3)} SOL · {usd(usdcBal)} test USDC
                {solBag > 0 && ` · a 15% drop costs you ${usd(solBag * 0.15)}`}
              </p>
              {usdcBal < 20 && (
                <button
                  onClick={getFunds}
                  disabled={funding}
                  className="mt-3 rounded-xl bg-white px-4 py-2 text-sm font-semibold text-slate-900 disabled:opacity-60"
                >
                  {funding ? "Sending… (up to 30s)" : "Get 1,000 test USDC"}
                </button>
              )}
              {faucetMsg && (
                <p className={`mt-2 text-sm ${faucetMsg.ok ? "text-white" : "font-medium text-red-100"}`}>
                  {faucetMsg.ok ? "✓ " : "⚠ "}
                  {faucetMsg.text}
                </p>
              )}
            </div>
          )}
        </section>

        {now && round.length > 0 ? (
          <CoverCard
            key={nextEnd ?? 0}
            markets={round}
            price={solPrice}
            bagUsd={solBag || 1000}
            usdcBalance={usdcBal}
            now={now}
            sender={sender}
            onBought={refreshAll}
          />
        ) : (
          <section className="rounded-3xl bg-white/85 p-6 text-slate-700 shadow-xl backdrop-blur">
            {umbrellas.data === null ? "Checking the forecast…" : "No umbrellas open right now. The next round opens soon."}
          </section>
        )}

        {now && (
          <MyUmbrellas
            markets={all}
            balances={balances.data}
            prices={prices.data}
            now={now}
            sender={sender}
            onClaimed={refreshAll}
          />
        )}

        {now && round.length > 0 && (
          <SellCard markets={round} usdcBalance={usdcBal} now={now} sender={sender} onDone={refreshAll} />
        )}

        <p className="text-center text-xs text-white/80">
          Devnet demo · test USDC only · priced by pm-AMM · settled by Pyth
        </p>
      </div>

      <AnimatePresence>
        {sender.status.state !== "idle" && (
          <motion.div
            initial={{ y: 40, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 40, opacity: 0 }}
            className="fixed inset-x-4 bottom-4 mx-auto max-w-md rounded-2xl bg-slate-900/95 p-4 text-sm text-white shadow-2xl"
            role="status"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-medium">
                  {sender.status.state === "pending" && `${sender.status.label}…`}
                  {sender.status.state === "done" && `${sender.status.label} ✓`}
                  {sender.status.state === "error" && `${sender.status.label} failed`}
                </p>
                {sender.status.state === "error" && <p className="mt-1 text-white/75">{sender.status.message}</p>}
                {sender.status.state === "done" && (
                  <a href={explorerTx(sender.status.signature)} target="_blank" rel="noreferrer" className="mt-1 inline-block text-sky-300 underline">
                    View on explorer
                  </a>
                )}
              </div>
              {sender.status.state !== "pending" && (
                <button onClick={sender.clear} className="text-white/60 hover:text-white" aria-label="Dismiss">
                  ✕
                </button>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

/** 0 at the reference price, 1 at the strike. */
function riskOf(m: UmbrellaMarket, price: number) {
  const span = m.referenceUsd - m.strikeUsd;
  if (span <= 0) return 0;
  return Math.min(Math.max((m.referenceUsd - price) / span, 0), 1);
}
