import { NextResponse } from "next/server";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createMintToInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { RPC_URL, USDC_MINT } from "@/lib/config";

const USDC_PER_DRIP = 1_000;
const SOL_TOP_UP = 0.01; // enough for dozens of devnet transactions
const COOLDOWN_MS = 10 * 60 * 1000;
const lastDrip = new Map<string, number>();

/** Devnet faucet: 1,000 mock USDC, plus a little SOL for fees if the wallet is empty. */
export async function POST(req: Request) {
  const secret = process.env.FAUCET_SECRET_KEY;
  if (!secret) return NextResponse.json({ error: "Faucet not configured" }, { status: 503 });

  let user: PublicKey;
  try {
    const { wallet } = await req.json();
    user = new PublicKey(wallet);
  } catch {
    return NextResponse.json({ error: "Invalid wallet" }, { status: 400 });
  }

  const key = user.toBase58();
  const last = lastDrip.get(key) ?? 0;
  if (Date.now() - last < COOLDOWN_MS) {
    return NextResponse.json({ error: "Try again in a few minutes" }, { status: 429 });
  }

  const authority = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(secret)));
  const connection = new Connection(RPC_URL, "confirmed");
  const ata = getAssociatedTokenAddressSync(USDC_MINT, user);
  const tx = new Transaction().add(
    createAssociatedTokenAccountIdempotentInstruction(authority.publicKey, ata, user, USDC_MINT),
    createMintToInstruction(USDC_MINT, ata, authority.publicKey, USDC_PER_DRIP * 1e6)
  );
  const lamports = await connection.getBalance(user);
  if (lamports < 0.005 * LAMPORTS_PER_SOL) {
    tx.add(
      SystemProgram.transfer({
        fromPubkey: authority.publicKey,
        toPubkey: user,
        lamports: SOL_TOP_UP * LAMPORTS_PER_SOL,
      })
    );
  }

  try {
    const signature = await sendAndConfirmTransaction(connection, tx, [authority]);
    lastDrip.set(key, Date.now());
    return NextResponse.json({ signature, usdc: USDC_PER_DRIP });
  } catch (e) {
    return NextResponse.json({ error: String((e as Error).message ?? e) }, { status: 500 });
  }
}
