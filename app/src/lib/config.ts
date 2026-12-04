import { PublicKey } from "@solana/web3.js";

export const RPC_URL = process.env.NEXT_PUBLIC_RPC_URL ?? "https://api.devnet.solana.com";
export const CLUSTER = "devnet";

export const PROGRAM_ID = new PublicKey("FvhwhDJJPmRCmpB6vGdYP3haL2ByHoMioNPd2TJJPxC3");

/** Mock USDC mint created by `scripts/umbrella.ts setup-usdc`. */
export const USDC_MINT = new PublicKey(
  process.env.NEXT_PUBLIC_USDC_MINT ?? "11111111111111111111111111111111"
);
export const USDC_DECIMALS = 6;

/** Pyth sponsored push-feed accounts on devnet (kept fresh by Pyth, no API key needed). */
export const ASSETS = {
  SOL: {
    symbol: "SOL",
    feedId: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
    feedAccount: new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE"),
  },
  JUP: {
    symbol: "JUP",
    feedId: "0a0408d619e9380abad35060f9192039ed5042fa6f82301d0e48bb52be830996",
    feedAccount: new PublicKey("7dbob1psH1iZBS7qPsm3Kwbf5DzSXK8Jyg31CTgTnxH5"),
  },
} as const;
export type AssetSymbol = keyof typeof ASSETS;

export function assetForFeed(feedHex: string): AssetSymbol | undefined {
  return (Object.keys(ASSETS) as AssetSymbol[]).find((a) => ASSETS[a].feedId === feedHex);
}

export const explorerTx = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=${CLUSTER}`;
export const explorerAddr = (addr: string) =>
  `https://explorer.solana.com/address/${addr}?cluster=${CLUSTER}`;
