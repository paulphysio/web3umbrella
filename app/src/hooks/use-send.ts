"use client";

import { useCallback, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import type { Transaction } from "@solana/web3.js";

export type TxStatus =
  | { state: "idle" }
  | { state: "pending"; label: string }
  | { state: "done"; label: string; signature: string }
  | { state: "error"; label: string; message: string };

/** Sign with the connected wallet, send, and wait for confirmation. */
export function useSend() {
  const { connection } = useConnection();
  const { publicKey, sendTransaction } = useWallet();
  const [status, setStatus] = useState<TxStatus>({ state: "idle" });

  const send = useCallback(
    async (label: string, build: () => Promise<Transaction>) => {
      if (!publicKey) return null;
      setStatus({ state: "pending", label });
      try {
        const tx = await build();
        const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash();
        tx.recentBlockhash = blockhash;
        tx.feePayer = publicKey;
        const signature = await sendTransaction(tx, connection);
        await connection.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, "confirmed");
        setStatus({ state: "done", label, signature });
        return signature;
      } catch (e) {
        setStatus({ state: "error", label, message: friendly(e) });
        return null;
      }
    },
    [connection, publicKey, sendTransaction]
  );

  return { send, status, clear: () => setStatus({ state: "idle" }) };
}

function friendly(e: unknown) {
  const msg = String((e as Error)?.message ?? e);
  if (/User rejected/i.test(msg)) return "You cancelled in your wallet.";
  if (/insufficient (funds|lamports)|0x1\b/i.test(msg)) return "Not enough balance. Grab test funds first.";
  if (/SlippageExceeded|InsufficientOutput|0x1775|0x1776/i.test(msg)) return "Price moved. Try again.";
  if (/MarketExpired/i.test(msg)) return "This umbrella just expired.";
  return msg.length > 140 ? msg.slice(0, 140) + "…" : msg;
}
