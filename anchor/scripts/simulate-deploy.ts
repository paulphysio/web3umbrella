/**
 * Simulate the BPF upgradeable loader DeployWithMaxDataLen instruction from an
 * existing buffer, to read the cluster's logs when `solana program deploy` fails
 * with a bare "invalid account data".
 *
 *   pnpm exec ts-node --transpile-only -P ./tsconfig.json scripts/simulate-deploy.ts <buffer>
 */
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  SYSVAR_CLOCK_PUBKEY,
  SYSVAR_RENT_PUBKEY,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
  ComputeBudgetProgram,
} from "@solana/web3.js";
import * as fs from "fs";
import * as os from "os";

const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

async function main() {
  const conn = new Connection("https://api.devnet.solana.com", "confirmed");
  const payer = Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(fs.readFileSync(`${os.homedir()}/.config/solana/id.json`, "utf8")))
  );
  const program = Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(fs.readFileSync("target/deploy/pm_amm-keypair.json", "utf8")))
  );
  const buffer = new PublicKey(process.argv[2]);
  const bufInfo = await conn.getAccountInfo(buffer);
  if (!bufInfo) throw new Error("buffer not found");
  const dataLen = bufInfo.data.length - 37; // UpgradeableLoaderState::Buffer header
  const [programData] = PublicKey.findProgramAddressSync([program.publicKey.toBuffer()], LOADER);

  const programSpace = 36;
  const lamports = await conn.getMinimumBalanceForRentExemption(programSpace);
  const create = SystemProgram.createAccount({
    fromPubkey: payer.publicKey,
    newAccountPubkey: program.publicKey,
    lamports,
    space: programSpace,
    programId: LOADER,
  });

  const data = Buffer.alloc(4 + 8);
  data.writeUInt32LE(2, 0); // DeployWithMaxDataLen
  data.writeBigUInt64LE(BigInt(dataLen), 4);
  const deploy = new TransactionInstruction({
    programId: LOADER,
    keys: [
      { pubkey: payer.publicKey, isSigner: true, isWritable: true },
      { pubkey: programData, isSigner: false, isWritable: true },
      { pubkey: program.publicKey, isSigner: false, isWritable: true },
      { pubkey: buffer, isSigner: false, isWritable: true },
      { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: payer.publicKey, isSigner: true, isWritable: false }, // upgrade authority
    ],
    data,
  });

  const { blockhash } = await conn.getLatestBlockhash();
  const msg = new TransactionMessage({
    payerKey: payer.publicKey,
    recentBlockhash: blockhash,
    instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), create, deploy],
  }).compileToV0Message();
  const tx = new VersionedTransaction(msg);
  tx.sign([payer, program]);
  const sim = await conn.simulateTransaction(tx, { sigVerify: true });
  console.log("err:", JSON.stringify(sim.value.err));
  for (const l of sim.value.logs ?? []) console.log("  ", l);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
