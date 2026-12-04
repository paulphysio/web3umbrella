/**
 * Umbrella devnet CLI.
 *
 *   ANCHOR_PROVIDER_URL=https://api.devnet.solana.com ANCHOR_WALLET=~/.config/solana/id.json \
 *   pnpm exec ts-node --transpile-only -P ./tsconfig.json scripts/umbrella.ts <command> [args]
 *
 * Commands:
 *   setup-usdc                         Create a mock USDC mint (6 decimals); saves it to umbrella.config.json
 *   mint <wallet> [amount]             Mint mock USDC to a wallet (default 1000)
 *   create <asset> <minutes> <liq> [drops]
 *                                      Create crash markets, e.g. `create SOL 60 500 5,10,15`
 *                                      = SOL -5%/-10%/-15% from the current Pyth price, expiring in 60 min,
 *                                      each seeded with 500 USDC of liquidity
 *   list                               List Umbrella markets and their state
 *   keeper [intervalSec]               Loop: settle every expired, unsettled Umbrella market
 */

import * as anchor from "@anchor-lang/core";
import {
  TOKEN_PROGRAM_ID,
  createMint,
  getOrCreateAssociatedTokenAccount,
  mintTo,
} from "@solana/spl-token";
import { ComputeBudgetProgram, PublicKey, SystemProgram } from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";

const TOKEN_METADATA_PROGRAM = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
const PYTH_PUSH_ORACLE = new PublicKey("pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT");

/** Pyth feed ids (hex, no 0x). */
export const FEEDS: Record<string, string> = {
  SOL: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
  JUP: "0a0408d619e9380abad35060f9192039ed5042fa6f82301d0e48bb52be830996",
};

const CONFIG_PATH = path.join(__dirname, "..", "umbrella.config.json");
type Config = { usdcMint?: string };
const loadConfig = (): Config =>
  fs.existsSync(CONFIG_PATH) ? JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8")) : {};
const saveConfig = (c: Config) => fs.writeFileSync(CONFIG_PATH, JSON.stringify(c, null, 2) + "\n");

/** Sponsored push-feed account for a Pyth feed (shard 0). */
export function feedAccount(feedHex: string): PublicKey {
  const shard = Buffer.alloc(2); // u16 LE = 0
  return PublicKey.findProgramAddressSync([shard, Buffer.from(feedHex, "hex")], PYTH_PUSH_ORACLE)[0];
}

/** Parse a Pyth PriceUpdateV2 account (same layout the program parses). */
export function parsePriceUpdate(data: Buffer) {
  let o = 8 + 32;
  const level = data[o];
  o += level === 0 ? 2 : 1;
  const feedId = data.subarray(o, o + 32).toString("hex");
  o += 32;
  const price = data.readBigInt64LE(o);
  const conf = data.readBigUInt64LE(o + 8);
  const expo = data.readInt32LE(o + 16);
  const publishTime = Number(data.readBigInt64LE(o + 20));
  return { verified: level === 1, feedId, price, conf, expo, publishTime };
}

function pdas(programId: PublicKey, marketId: anchor.BN) {
  const [market] = PublicKey.findProgramAddressSync(
    [Buffer.from("market"), marketId.toArrayLike(Buffer, "le", 8)],
    programId
  );
  const seed = (s: string) => PublicKey.findProgramAddressSync([Buffer.from(s), market.toBuffer()], programId)[0];
  const meta = (mint: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from("metadata"), TOKEN_METADATA_PROGRAM.toBuffer(), mint.toBuffer()],
      TOKEN_METADATA_PROGRAM
    )[0];
  const yesMint = seed("yes_mint");
  const noMint = seed("no_mint");
  return {
    market,
    yesMint,
    noMint,
    vault: seed("vault"),
    umbrella: seed("umbrella"),
    yesMetadata: meta(yesMint),
    noMetadata: meta(noMint),
  };
}

const cu = () => ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 });

function fmtTime(ts: number) {
  return new Date(ts * 1000).toISOString().slice(5, 16).replace("T", " ") + " UTC";
}

async function main() {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const idl = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "target", "idl", "pm_amm.json"), "utf8"));
  const program = new anchor.Program(idl, provider) as any;
  const payer = (provider.wallet as any).payer as anchor.web3.Keypair;
  const wallet = provider.wallet.publicKey;
  const conn = provider.connection;
  const config = loadConfig();
  const [cmd, ...args] = process.argv.slice(2);

  const usdc = () => {
    if (!config.usdcMint) throw new Error("No USDC mint yet: run `setup-usdc` first");
    return new PublicKey(config.usdcMint);
  };

  switch (cmd) {
    case "setup-usdc": {
      if (config.usdcMint) {
        console.log(`Mock USDC already set: ${config.usdcMint}`);
        break;
      }
      const mint = await createMint(conn, payer, wallet, null, 6);
      saveConfig({ ...config, usdcMint: mint.toBase58() });
      console.log(`Mock USDC mint: ${mint.toBase58()} (saved to umbrella.config.json)`);
      break;
    }

    case "mint": {
      const to = new PublicKey(args[0] ?? wallet);
      const amount = Number(args[1] ?? 1000);
      const ata = await getOrCreateAssociatedTokenAccount(conn, payer, usdc(), to);
      await mintTo(conn, payer, usdc(), ata.address, payer, BigInt(Math.round(amount * 1e6)));
      console.log(`Minted ${amount} USDC to ${to.toBase58()} (ATA ${ata.address.toBase58()})`);
      break;
    }

    case "create": {
      const asset = (args[0] ?? "SOL").toUpperCase();
      const minutes = Number(args[1] ?? 60);
      const liquidity = Number(args[2] ?? 500);
      const drops = (args[3] ?? "5,10,15").split(",").map(Number);
      const feedHex = FEEDS[asset];
      if (!feedHex) throw new Error(`Unknown asset ${asset}`);

      const info = await conn.getAccountInfo(feedAccount(feedHex));
      if (!info) throw new Error(`No Pyth feed account for ${asset}`);
      const ref = parsePriceUpdate(info.data);
      const refUsd = Number(ref.price) * 10 ** ref.expo;
      const endTs = Math.floor(Date.now() / 1000) + minutes * 60;
      console.log(`${asset} reference $${refUsd.toFixed(4)} | expiry ${fmtTime(endTs)} | ${liquidity} USDC each`);

      // Make sure the creator holds enough mock USDC to seed liquidity.
      const userUsdc = await getOrCreateAssociatedTokenAccount(conn, payer, usdc(), wallet);
      const need = BigInt(Math.round(liquidity * drops.length * 1e6));
      if (userUsdc.amount < need) await mintTo(conn, payer, usdc(), userUsdc.address, payer, need - userUsdc.amount);

      for (const drop of drops) {
        const marketId = new anchor.BN(Date.now() % 1_000_000_000_000);
        const a = pdas(program.programId, marketId);
        const dropBps = Math.round(drop * 100);
        const strike = (ref.price * BigInt(10_000 - dropBps)) / 10_000n;
        const strikeUsd = Number(strike) * 10 ** ref.expo;
        const name = `${asset} below $${strikeUsd.toFixed(2)} (-${drop}%)`;

        await program.methods
          .initializeMarket(marketId, new anchor.BN(endTs), name)
          .accounts({
            authority: wallet,
            market: a.market,
            collateralMint: usdc(),
            yesMint: a.yesMint,
            noMint: a.noMint,
            vault: a.vault,
            yesMetadata: a.yesMetadata,
            noMetadata: a.noMetadata,
            tokenMetadataProgram: TOKEN_METADATA_PROGRAM,
            systemProgram: SystemProgram.programId,
            tokenProgram: TOKEN_PROGRAM_ID,
            rent: anchor.web3.SYSVAR_RENT_PUBKEY,
          })
          .preInstructions([cu()])
          .rpc();

        await program.methods
          .createUmbrella(
            Array.from(Buffer.from(feedHex, "hex")),
            new anchor.BN(strike.toString()),
            ref.expo,
            new anchor.BN(ref.price.toString()),
            dropBps
          )
          .accounts({
            creator: wallet,
            market: a.market,
            umbrella: a.umbrella,
            systemProgram: SystemProgram.programId,
          })
          .rpc();

        if (liquidity > 0) {
          const [lp] = PublicKey.findProgramAddressSync(
            [Buffer.from("lp"), a.market.toBuffer(), wallet.toBuffer()],
            program.programId
          );
          await program.methods
            .depositLiquidity(new anchor.BN(Math.round(liquidity * 1e6)))
            .accounts({
              signer: wallet,
              market: a.market,
              collateralMint: usdc(),
              vault: a.vault,
              userCollateral: userUsdc.address,
              lpPosition: lp,
              systemProgram: SystemProgram.programId,
              tokenProgram: TOKEN_PROGRAM_ID,
            })
            .preInstructions([cu()])
            .rpc();
        }
        console.log(`  ✓ ${name}  market ${a.market.toBase58()}`);
        await new Promise((r) => setTimeout(r, 1200)); // distinct market ids
      }
      break;
    }

    case "list": {
      const now = Date.now() / 1000;
      for (const { account: u } of await program.account.umbrella.all()) {
        const m = await program.account.market.fetch(u.market);
        const name = Buffer.from(m.name).toString("utf8").replace(/\0+$/, "");
        const state = m.resolved
          ? `settled: ${m.winningSide === 1 ? "CRASHED (YES)" : "held (NO)"}`
          : m.endTs.toNumber() <= now
          ? "expired, awaiting settle"
          : `open, expires ${fmtTime(m.endTs.toNumber())}`;
        console.log(`${u.market.toBase58()}  ${name.padEnd(30)}  ${state}`);
      }
      break;
    }

    case "keeper": {
      const interval = Number(args[0] ?? 15) * 1000;
      console.log(`Keeper running every ${interval / 1000}s`);
      for (;;) {
        try {
          const now = Math.floor(Date.now() / 1000);
          for (const { publicKey, account: u } of await program.account.umbrella.all()) {
            if (u.settled) continue;
            const m = await program.account.market.fetch(u.market);
            if (m.resolved || m.endTs.toNumber() > now) continue;
            const feedHex = Buffer.from(u.feedId).toString("hex");
            const feed = feedAccount(feedHex);
            const info = await conn.getAccountInfo(feed);
            if (!info) continue;
            const p = parsePriceUpdate(info.data);
            if (p.publishTime < m.endTs.toNumber()) continue; // wait for a post-expiry price
            const sig = await program.methods
              .settle()
              .accounts({ payer: wallet, market: u.market, umbrella: publicKey, priceUpdate: feed })
              .rpc();
            console.log(`settled ${u.market.toBase58()} at ${Number(p.price) * 10 ** p.expo} (${sig})`);
          }
        } catch (e: any) {
          console.error("keeper error:", e.message ?? e);
        }
        await new Promise((r) => setTimeout(r, interval));
      }
    }

    default:
      console.log("Commands: setup-usdc | mint <wallet> [amount] | create <asset> <minutes> <liq> [drops] | list | keeper [sec]");
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
