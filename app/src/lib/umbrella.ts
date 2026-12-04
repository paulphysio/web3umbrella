import { AnchorProvider, BN, Program, type Idl } from "@anchor-lang/core";
import {
  ComputeBudgetProgram,
  Connection,
  PublicKey,
  SystemProgram,
  Transaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import idl from "./idl.json";
import { PROGRAM_ID, USDC_MINT, assetForFeed, type AssetSymbol } from "./config";
import { estimateSwapOutput, i80f48ToNumber, priceFromReserves } from "./pm-math";

const USDC = 1e6;

export type UmbrellaMarket = {
  umbrella: PublicKey;
  market: PublicKey;
  name: string;
  asset: AssetSymbol;
  dropPct: number;
  strikeUsd: number;
  referenceUsd: number;
  endTs: number;
  resolved: boolean;
  /** true = price fell below the strike (YES/cover pays), false = held, null = not settled */
  crashed: boolean | null;
  settleUsd: number | null;
  yesMint: PublicKey;
  noMint: PublicKey;
  vault: PublicKey;
  reserveYes: number; // base units
  reserveNo: number;
  lZero: number;
  totalLpShares: number;
};

/** Read-only Anchor client; signing happens in the wallet adapter. */
export function getProgram(connection: Connection, wallet?: PublicKey) {
  const readOnlyWallet = {
    publicKey: wallet ?? PublicKey.default,
    signTransaction: async <T,>(t: T) => t,
    signAllTransactions: async <T,>(t: T[]) => t,
  };
  const provider = new AnchorProvider(connection, readOnlyWallet as never, { commitment: "confirmed" });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return new Program({ ...(idl as Idl), address: PROGRAM_ID.toBase58() }, provider) as any;
}

const num = (v: { toString(): string }) => Number(v.toString());

export async function fetchUmbrellas(connection: Connection): Promise<UmbrellaMarket[]> {
  const program = getProgram(connection);
  const umbrellas = await program.account.umbrella.all();
  if (umbrellas.length === 0) return [];
  const markets = await program.account.market.fetchMultiple(
    umbrellas.map((u: { account: { market: PublicKey } }) => u.account.market)
  );
  const out: UmbrellaMarket[] = [];
  umbrellas.forEach(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ({ publicKey, account: u }: { publicKey: PublicKey; account: any }, i: number) => {
      const m = markets[i];
      if (!m) return;
      const feedHex = Buffer.from(u.feedId).toString("hex");
      const asset = assetForFeed(feedHex);
      if (!asset) return;
      const scale = 10 ** u.strikeExpo;
      out.push({
        umbrella: publicKey,
        market: u.market,
        name: Buffer.from(m.name).toString("utf8").replace(/\0+$/, ""),
        asset,
        dropPct: u.dropBps / 100,
        strikeUsd: num(u.strikePrice) * scale,
        referenceUsd: num(u.referencePrice) * scale,
        endTs: num(m.endTs),
        resolved: m.resolved,
        crashed: m.resolved ? m.winningSide === 1 : null,
        settleUsd: u.settled ? num(u.settlePrice) * 10 ** u.settleExpo : null,
        yesMint: m.yesMint,
        noMint: m.noMint,
        vault: m.vault,
        reserveYes: i80f48ToNumber(m.reserveYes),
        reserveNo: i80f48ToNumber(m.reserveNo),
        lZero: i80f48ToNumber(m.lZero),
        totalLpShares: i80f48ToNumber(m.totalLpShares),
      });
    }
  );
  return out.sort((a, b) => a.endTs - b.endTs || a.dropPct - b.dropPct);
}

export function lEffAt(m: UmbrellaMarket, now: number) {
  return m.lZero * Math.sqrt(Math.max(m.endTs - now, 1));
}

/** Market-implied chance the crash happens (price of 1 YES in USDC). */
export function crashOdds(m: UmbrellaMarket, now: number) {
  const l = lEffAt(m, now);
  if (l <= 0 || (m.reserveYes <= 0 && m.reserveNo <= 0)) return null;
  return priceFromReserves(m.reserveYes, m.reserveNo, l);
}

/** Cover (USDC paid out if it crashes) bought by spending `premiumUsd`. */
export function coverForPremium(m: UmbrellaMarket, premiumUsd: number, now: number) {
  const est = estimateSwapOutput(m.reserveYes, m.reserveNo, lEffAt(m, now), premiumUsd * USDC, "yes");
  return est.output / USDC;
}

/** Premium needed to get `coverUsd` of cover. Binary search over the AMM quote. */
export function premiumForCover(m: UmbrellaMarket, coverUsd: number, now: number) {
  if (coverUsd <= 0) return 0;
  let lo = 0;
  let hi = coverUsd; // a YES never costs more than $1
  if (coverForPremium(m, hi, now) < coverUsd) return null; // not enough liquidity
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (coverForPremium(m, mid, now) < coverUsd) lo = mid;
    else hi = mid;
  }
  return hi;
}

/** Largest cover the pool can sell right now (keeps the quote sane). */
export function maxCover(m: UmbrellaMarket, now: number) {
  return Math.floor(coverForPremium(m, m.reserveYes / USDC, now) * 0.9);
}

const cu = () => ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }); // pm-AMM swap math needs ~435k CU

function atas(user: PublicKey, m: UmbrellaMarket) {
  return {
    userCollateral: getAssociatedTokenAddressSync(USDC_MINT, user),
    userYes: getAssociatedTokenAddressSync(m.yesMint, user),
    userNo: getAssociatedTokenAddressSync(m.noMint, user),
  };
}

function ensureAtas(user: PublicKey, m: UmbrellaMarket): TransactionInstruction[] {
  const a = atas(user, m);
  return [
    createAssociatedTokenAccountIdempotentInstruction(user, a.userYes, user, m.yesMint),
    createAssociatedTokenAccountIdempotentInstruction(user, a.userNo, user, m.noMint),
  ];
}

/** Buy cover: spend USDC for YES tokens (1 YES pays $1 if the crash happens). */
export async function buildBuyTx(
  connection: Connection,
  user: PublicKey,
  m: UmbrellaMarket,
  premiumUsd: number,
  minCoverUsd: number
) {
  const program = getProgram(connection, user);
  const ix = await program.methods
    .swap({ usdcToYes: {} }, new BN(Math.round(premiumUsd * USDC)), new BN(Math.floor(minCoverUsd * USDC)))
    .accounts({
      signer: user,
      market: m.market,
      collateralMint: USDC_MINT,
      yesMint: m.yesMint,
      noMint: m.noMint,
      vault: m.vault,
      ...atas(user, m),
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .instruction();
  return new Transaction().add(cu(), ...ensureAtas(user, m), ix);
}

/** After settlement: burns all of the user's YES/NO, pays $1 per winning token, closes the accounts. */
export async function buildClaimTx(connection: Connection, user: PublicKey, m: UmbrellaMarket) {
  const program = getProgram(connection, user);
  const ix = await program.methods
    .claimWinnings(new BN(0)) // amount is ignored on-chain

    .accounts({
      signer: user,
      market: m.market,
      collateralMint: USDC_MINT,
      yesMint: m.yesMint,
      noMint: m.noMint,
      vault: m.vault,
      ...atas(user, m),
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .instruction();
  return new Transaction().add(cu(), ...ensureAtas(user, m), ix);
}

/** Sell umbrellas: provide USDC liquidity to the market and earn the premiums. */
export async function buildSellTx(connection: Connection, user: PublicKey, m: UmbrellaMarket, usdc: number) {
  const program = getProgram(connection, user);
  const [lpPosition] = PublicKey.findProgramAddressSync(
    [Buffer.from("lp"), m.market.toBuffer(), user.toBuffer()],
    PROGRAM_ID
  );
  const ix = await program.methods
    .depositLiquidity(new BN(Math.round(usdc * USDC)))
    .accounts({
      signer: user,
      market: m.market,
      collateralMint: USDC_MINT,
      vault: m.vault,
      userCollateral: atas(user, m).userCollateral,
      lpPosition,
      systemProgram: SystemProgram.programId,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .instruction();
  return new Transaction().add(cu(), ix);
}
