"use client";

import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { motion } from "framer-motion";
import { buildClaimTx, type UmbrellaMarket } from "@/lib/umbrella";
import { tokenBalance, type Balances, type Prices } from "@/hooks/data";
import type { useSend } from "@/hooks/use-send";
import { countdown, usd } from "@/lib/format";

type Props = {
  markets: UmbrellaMarket[];
  balances: Balances | null;
  prices: Prices | null;
  now: number;
  sender: ReturnType<typeof useSend>;
  onClaimed: () => void;
};

export function MyUmbrellas({ markets, balances, prices, now, sender, onClaimed }: Props) {
  const { connection } = useConnection();
  const { publicKey } = useWallet();

  const held = markets
    .map((m) => ({ m, cover: Number(tokenBalance(balances, m.yesMint)) / 1e6, no: tokenBalance(balances, m.noMint) }))
    .filter((p) => p.cover > 0.000001 || p.no > 0n);
  if (!publicKey || held.length === 0) return null;

  return (
    <section className="rounded-3xl bg-white/90 p-6 shadow-xl shadow-sky-900/10 backdrop-blur">
      <h2 className="text-lg font-semibold text-slate-900">Your umbrellas</h2>
      <ul className="mt-4 space-y-3">
        {held.map(({ m, cover }) => {
          const price = prices?.[m.asset]?.price;
          const expired = m.endTs <= now;
          const paid = m.resolved && m.crashed;
          return (
            <motion.li
              key={m.market.toBase58()}
              layout
              className={`rounded-2xl border p-4 ${paid ? "border-sky-300 bg-sky-50" : "border-slate-200 bg-white"}`}
            >
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="font-medium text-slate-900">
                    {usd(cover, 0)} if {m.asset} &lt; {usd(m.strikeUsd)}
                  </div>
                  <div className="text-sm text-slate-500">
                    {m.resolved
                      ? `Settled at ${usd(m.settleUsd ?? 0)}`
                      : expired
                      ? "Expired, settling with Pyth…"
                      : `${m.asset} ${price ? usd(price) : "…"} · ends in ${countdown(m.endTs - now)}`}
                  </div>
                </div>
                {m.resolved ? (
                  paid ? (
                    <button
                      onClick={async () => {
                        if (await sender.send(`Collecting ${usd(cover, 0)}`, () => buildClaimTx(connection, publicKey, m)))
                          onClaimed();
                      }}
                      disabled={sender.status.state === "pending"}
                      className="shrink-0 rounded-xl bg-sky-600 px-4 py-2 font-semibold text-white hover:bg-sky-500 disabled:bg-slate-300"
                    >
                      Collect {usd(cover, 0)}
                    </button>
                  ) : (
                    <span className="shrink-0 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800">
                      Stayed sunny
                    </span>
                  )
                ) : (
                  <span className="shrink-0 rounded-xl bg-slate-100 px-3 py-2 text-sm text-slate-600">
                    {expired ? "Settling" : "Active"}
                  </span>
                )}
              </div>
              {paid && (
                <p className="mt-3 text-sm font-medium text-sky-800">
                  It rained. {m.asset} closed below your line, and your umbrella paid out.
                </p>
              )}
            </motion.li>
          );
        })}
      </ul>
    </section>
  );
}
