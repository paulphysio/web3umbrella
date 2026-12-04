"use client";

import { useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { buildSellTx, crashOdds, type UmbrellaMarket } from "@/lib/umbrella";
import type { useSend } from "@/hooks/use-send";
import { usd } from "@/lib/format";

type Props = {
  markets: UmbrellaMarket[];
  usdcBalance: number;
  now: number;
  sender: ReturnType<typeof useSend>;
  onDone: () => void;
};

/** Yield side: deposit USDC as liquidity, i.e. sell umbrellas and collect premiums. */
export function SellCard({ markets, usdcBalance, now, sender, onDone }: Props) {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const [open, setOpen] = useState(false);
  const [idx, setIdx] = useState(markets.length - 1); // deepest drop = least likely to pay out
  const [amount, setAmount] = useState(100);
  const m = markets[Math.min(idx, markets.length - 1)];
  const odds = crashOdds(m, now);

  return (
    <section className="rounded-3xl bg-white/70 p-6 shadow-lg shadow-sky-900/10 backdrop-blur">
      <button onClick={() => setOpen(!open)} className="flex w-full items-center justify-between text-left">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Sell umbrellas, earn yield</h2>
          <p className="text-sm text-slate-600">Bet on calm markets. Collect what crash-worriers pay.</p>
        </div>
        <span className="text-2xl text-slate-400">{open ? "−" : "+"}</span>
      </button>

      {open && (
        <div className="mt-5 space-y-4">
          <div className="grid grid-cols-3 gap-2">
            {markets.map((mk, i) => (
              <button
                key={mk.market.toBase58()}
                onClick={() => setIdx(i)}
                className={`rounded-2xl border px-3 py-2 text-sm ${
                  i === idx ? "border-slate-900 bg-slate-900 text-white" : "border-slate-200 bg-white text-slate-700"
                }`}
              >
                −{mk.dropPct}% line
              </button>
            ))}
          </div>
          <div className="flex items-center gap-3">
            <input
              type="number"
              min={10}
              value={amount}
              onChange={(e) => setAmount(Number(e.target.value))}
              className="w-32 rounded-xl border border-slate-200 bg-white px-3 py-2 text-lg tabular-nums"
              aria-label="USDC to provide"
            />
            <span className="text-slate-600">USDC</span>
          </div>
          <p className="rounded-2xl bg-amber-50 p-3 text-sm text-amber-900">
            Risk in plain words: if {m.asset} falls below {usd(m.strikeUsd)}, umbrella buyers get paid from this pool
            and you can lose most of what you put in. The market puts that chance at{" "}
            {odds === null ? "—" : `${Math.round(odds * 100)}%`}.
          </p>
          <button
            disabled={!publicKey || amount <= 0 || amount > usdcBalance || sender.status.state === "pending"}
            onClick={async () => {
              if (!publicKey) return;
              if (await sender.send(`Selling umbrellas with ${usd(amount, 0)}`, () => buildSellTx(connection, publicKey, m, amount)))
                onDone();
            }}
            className="w-full rounded-2xl bg-slate-900 py-3 font-semibold text-white disabled:bg-slate-300"
          >
            {amount > usdcBalance ? "Not enough USDC" : `Provide ${usd(amount, 0)}`}
          </button>
        </div>
      )}
    </section>
  );
}
