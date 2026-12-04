"use client";

import { useMemo, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { useConnection } from "@solana/wallet-adapter-react";
import { buildBuyTx, crashOdds, maxCover, premiumForCover, type UmbrellaMarket } from "@/lib/umbrella";
import { usd, countdown } from "@/lib/format";
import type { useSend } from "@/hooks/use-send";

type Props = {
  markets: UmbrellaMarket[]; // open markets for one asset + expiry
  price: number | undefined;
  bagUsd: number;
  usdcBalance: number;
  now: number;
  sender: ReturnType<typeof useSend>;
  onBought: () => void;
};

export function CoverCard({ markets, price, bagUsd, usdcBalance, now, sender, onBought }: Props) {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const [idx, setIdx] = useState(Math.min(1, markets.length - 1));
  const m = markets[Math.min(idx, markets.length - 1)];

  const cap = Math.max(10, maxCover(m, now));
  // Default cover = what the bag would lose at this drop.
  const suggested = Math.min(cap, Math.max(10, Math.round((bagUsd * m.dropPct) / 100 / 10) * 10));
  // Cover chosen per market; falls back to the suggestion until the user moves the slider.
  const [chosen, setChosen] = useState<Record<string, number>>({});
  const key = m.market.toBase58();
  const cover = chosen[key] ?? suggested;
  const setCover = (v: number) => setChosen((c) => ({ ...c, [key]: v }));

  const premium = useMemo(() => premiumForCover(m, cover, now), [m, cover, now]);
  const odds = crashOdds(m, now);
  const canAfford = premium !== null && premium <= usdcBalance;

  const buy = async () => {
    if (!publicKey || premium === null) return;
    const sig = await sender.send(`Covering ${usd(cover)}`, () =>
      buildBuyTx(connection, publicKey, m, premium * 1.01, cover * 0.97)
    );
    if (sig) onBought();
  };

  return (
    <section className="rounded-3xl bg-white/90 p-6 shadow-xl shadow-sky-900/10 backdrop-blur">
      <div className="flex items-baseline justify-between">
        <h2 className="text-lg font-semibold text-slate-900">Protect me if {m.asset} drops</h2>
        <span className="text-sm tabular-nums text-slate-500">ends in {countdown(m.endTs - now)}</span>
      </div>

      <div className="mt-4 grid grid-cols-3 gap-2" role="radiogroup" aria-label="Drop threshold">
        {markets.map((mk, i) => (
          <button
            key={mk.market.toBase58()}
            role="radio"
            aria-checked={i === idx}
            onClick={() => setIdx(i)}
            className={`rounded-2xl border px-3 py-3 text-center transition ${
              i === idx
                ? "border-sky-600 bg-sky-600 text-white shadow-md"
                : "border-slate-200 bg-white text-slate-700 hover:border-sky-300"
            }`}
          >
            <div className="text-xl font-semibold">−{mk.dropPct}%</div>
            <div className={`text-xs ${i === idx ? "text-sky-100" : "text-slate-500"}`}>
              below {usd(mk.strikeUsd)}
            </div>
          </button>
        ))}
      </div>

      <label className="mt-6 block text-sm font-medium text-slate-600" htmlFor="cover">
        Pay me if it happens
      </label>
      <div className="mt-1 text-4xl font-semibold tabular-nums text-slate-900">{usd(cover, 0)}</div>
      <input
        id="cover"
        type="range"
        min={10}
        max={cap}
        step={10}
        value={Math.min(cover, cap)}
        onChange={(e) => setCover(Number(e.target.value))}
        className="mt-3 w-full accent-sky-600"
      />

      <div className="mt-5 flex items-end justify-between rounded-2xl bg-sky-50 px-4 py-3">
        <div>
          <div className="text-xs uppercase tracking-wide text-slate-500">Cost</div>
          <div className="text-2xl font-semibold tabular-nums text-slate-900">
            {premium === null ? "—" : usd(premium)}
          </div>
        </div>
        <div className="text-right text-sm text-slate-600">
          {odds !== null && <div>Market odds {Math.round(odds * 100)}%</div>}
          {price !== undefined && (
            <div>
              {m.asset} now {usd(price)}
            </div>
          )}
        </div>
      </div>

      <button
        onClick={buy}
        disabled={!publicKey || premium === null || !canAfford || sender.status.state === "pending"}
        className="mt-5 w-full rounded-2xl bg-slate-900 py-4 text-lg font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:bg-slate-300"
      >
        {!publicKey
          ? "Connect a wallet"
          : premium === null
          ? "Not enough sellers for this size"
          : !canAfford
          ? "Get test USDC first"
          : `Get covered for ${usd(premium)}`}
      </button>
      <p className="mt-3 text-center text-xs text-slate-500">
        Pays {usd(cover, 0)} if {m.asset} is below {usd(m.strikeUsd)} at expiry, settled by Pyth. Otherwise the cost is spent.
      </p>
    </section>
  );
}
