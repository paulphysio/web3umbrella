"use client";

import { useCallback, useEffect, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { ASSETS, USDC_MINT, type AssetSymbol } from "@/lib/config";
import { parsePriceUpdate } from "@/lib/pyth";
import { fetchUmbrellas, type UmbrellaMarket } from "@/lib/umbrella";

/** Unix seconds, ticking. null until mounted (keeps render free of Date.now()). */
export function useNow(intervalMs = 1000) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Math.floor(Date.now() / 1000));
    tick();
    const id = setInterval(tick, intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

/** Poll an async loader; returns data, error and a manual refresh. */
function usePoll<T>(load: () => Promise<T>, intervalMs: number, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    let alive = true;
    const run = () =>
      load()
        .then((d) => {
          if (alive) {
            setData(d);
            setError(null);
          }
        })
        .catch((e) => alive && setError(String(e?.message ?? e)));
    run();
    const id = setInterval(run, intervalMs);
    return () => {
      alive = false;
      clearInterval(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick, intervalMs]);
  return { data, error, refresh };
}

export type Prices = Record<AssetSymbol, { price: number; publishTime: number } | undefined>;

export function usePrices() {
  const { connection } = useConnection();
  return usePoll<Prices>(
    async () => {
      const syms = Object.keys(ASSETS) as AssetSymbol[];
      const infos = await connection.getMultipleAccountsInfo(syms.map((s) => ASSETS[s].feedAccount));
      const out = {} as Prices;
      syms.forEach((s, i) => {
        const info = infos[i];
        out[s] = info ? parsePriceUpdate(info.data) : undefined;
      });
      return out;
    },
    5000,
    [connection]
  );
}

export function useUmbrellas() {
  const { connection } = useConnection();
  return usePoll<UmbrellaMarket[]>(() => fetchUmbrellas(connection), 10_000, [connection]);
}

export type Balances = { sol: number; usdc: number; tokens: Map<string, bigint> };

export function useBalances() {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  return usePoll<Balances | null>(
    async () => {
      if (!publicKey) return null;
      const [lamports, parsed] = await Promise.all([
        connection.getBalance(publicKey),
        connection.getParsedTokenAccountsByOwner(publicKey, { programId: TOKEN_PROGRAM_ID }),
      ]);
      const tokens = new Map<string, bigint>();
      for (const { account } of parsed.value) {
        const info = account.data.parsed.info;
        const prev = tokens.get(info.mint) ?? 0n;
        tokens.set(info.mint, prev + BigInt(info.tokenAmount.amount));
      }
      return {
        sol: lamports / LAMPORTS_PER_SOL,
        usdc: Number(tokens.get(USDC_MINT.toBase58()) ?? 0n) / 1e6,
        tokens,
      };
    },
    8000,
    [connection, publicKey?.toBase58()]
  );
}

export const tokenBalance = (b: Balances | null | undefined, mint: PublicKey) =>
  b?.tokens.get(mint.toBase58()) ?? 0n;
