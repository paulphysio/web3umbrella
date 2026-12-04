"use client";

import { useCallback, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import type { Connection, Transaction } from "@solana/web3.js";

export type TxStatus =
  | { state: "idle" }
  | { state: "pending"; label: string }
  | { state: "done"; label: string; signature: string }
  | { state: "error"; label: string; message: string };

/** Sign with the connected wallet, send, and wait for confirmation. */
export function useSend() {
  const { connection } = useConnection();
  const { publicKey, sendTransaction, signTransaction } = useWallet();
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
        let signature: string;
        if (signTransaction) {
          // Wallet only signs; we broadcast to our own devnet RPC and keep re-sending until it lands.
          // (Letting the wallet send means it uses its own RPC, where devnet transactions can vanish.)
          const signed = await signTransaction(tx);
          const raw = signed.serialize();
          signature = await connection.sendRawTransaction(raw, { maxRetries: 0 });
          await confirmWithRebroadcast(connection, raw, signature, lastValidBlockHeight);
        } else {
          signature = await sendTransaction(tx, connection);
          await connection.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, "confirmed");
        }
        setStatus({ state: "done", label, signature });
        return signature;
      } catch (e) {
        console.error(label, e);
        setStatus({ state: "error", label, message: friendly(e) });
        return null;
      }
    },
    [connection, publicKey, sendTransaction, signTransaction]
  );

  return { send, status, clear: () => setStatus({ state: "idle" }) };
}

async function confirmWithRebroadcast(
  connection: Connection,
  raw: Uint8Array,
  signature: string,
  lastValidBlockHeight: number
) {
  for (;;) {
    const { value } = await connection.getSignatureStatuses([signature]);
    const st = value[0];
    if (st?.err) throw new Error(`Transaction failed on-chain: ${JSON.stringify(st.err)}`);
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return;
    if ((await connection.getBlockHeight("confirmed")) > lastValidBlockHeight) {
      throw new Error("Devnet didn't include the transaction in time. Please try again.");
    }
    connection.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => {});
    await new Promise((r) => setTimeout(r, 2000));
  }
}

function friendly(e: unknown) {
  // web3.js SendTransactionError carries the program logs; surface the useful line.
  const logs: string[] = (e as { logs?: string[] })?.logs ?? [];
  const logLine = logs.find((l) => /Error Message:|failed:/.test(l));
  const msg = String((e as Error)?.message ?? e) + (logLine ? " " + logLine : "");
  if (/User rejected/i.test(msg)) return "You cancelled in your wallet.";
  if (/insufficient (funds|lamports)|0x1\b/i.test(msg)) return "Not enough balance. Grab test funds first.";
  if (/SlippageExceeded|InsufficientOutput|0x1775|0x1776/i.test(msg)) return "Price moved. Try again.";
  if (/MarketExpired/i.test(msg)) return "This umbrella just expired.";
  return msg.length > 140 ? msg.slice(0, 140) + "…" : msg;
}
