// Diễn tập trọn vòng với hai guardian Falcon-512 thật (không phải khoá demo), ký bằng CLI falcon-guardian.
// Chạy được trên devnet: ví trả phí đọc từ file, không cần airdrop. Khoá và báo cáo nằm trong DRILL_DIR, ngoài repo.
//   FALCON_BIN=<thư mục binary> DRILL_DIR=<thư mục mới> DRILL_WALLET=<{pkcs8, publicKey}> E2E_RPC=<rpc> \
//     npx vitest run test/falcon-drill.e2e.test.ts
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  appendTransactionMessageInstructions,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageConfig,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
import { getCreateAccountWithSeedInstruction } from "@solana-program/system";
import { TOKEN_PROGRAM_ADDRESS, getInitializeMint2Instruction } from "@solana-program/token";
import { MODE_LOCKDOWN, MODE_NORMAL, findProposalPda } from "@quantum-exposure/authority-guard-client";
import { MINT_RENT, buildAttackExecute, buildAttackProposal, drillMintAddress, simulate } from "@/lib/drill";
import { TokenAuthority, buildAdoptMint, buildInitGuard, nextGuardId } from "@/lib/guard";
import { loadGuard, verifyProtected } from "@/lib/protect";
import { buildUnlockExecute } from "@/lib/recover";
import type { CountedRpc } from "@/lib/rpc";
import { v1Message } from "@/lib/send";
import { buildVectorInitialize, parseGuardianPub } from "@/lib/vector-account";

const { FALCON_BIN: BIN, DRILL_DIR: DIR, DRILL_WALLET: WALLET } = process.env;
const RPC = process.env.E2E_RPC || "http://127.0.0.1:8899";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.runIf(BIN && DIR && WALLET)("diễn tập trọn vòng với guardian Falcon thật", () => {
  it("mint vào Guard, tấn công, lockdown, Unlock hai chữ ký Falcon, khoá cũ vô hiệu", async () => {
    const rpc = createSolanaRpc(RPC);
    const counted = rpc as unknown as CountedRpc;
    mkdirSync(DIR!, { recursive: true, mode: 0o700 });
    const steps: Array<{ step: string; signature: string }> = [];
    const report: Record<string, unknown> = { steps };
    const save = () => writeFileSync(join(DIR!, "report.json"), JSON.stringify(report, null, 2));

    const keypair = async (name: string, bytes: Uint8Array) => {
      writeFileSync(join(DIR!, `${name}.json`), JSON.stringify([...bytes]), { mode: 0o600 });
      return createKeyPairSignerFromBytes(bytes);
    };
    const generate = (name: string) => {
      const pair = generateKeyPairSync("ed25519");
      return keypair(name, new Uint8Array([
        ...pair.privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32),
        ...pair.publicKey.export({ format: "der", type: "spki" }).subarray(-32),
      ]));
    };
    const raw = JSON.parse(readFileSync(WALLET!, "utf8")) as { pkcs8: number[]; publicKey: number[] };
    const payer = await keypair("payer", new Uint8Array([...raw.pkcs8.slice(-32), ...raw.publicKey]));
    const [operator, fresh] = [await generate("operator-cu"), await generate("operator-moi")];

    async function send(step: string, instructions: Instruction[], v1 = false) {
      const { value: blockhash } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
      const message = v1
        ? setTransactionMessageConfig({ computeUnitLimit: 400_000, loadedAccountsDataSizeLimit: 256 * 1024 }, v1Message(payer, blockhash, instructions))
        : pipe(
            createTransactionMessage({ version: 0 }),
            (m) => setTransactionMessageFeePayerSigner(payer, m),
            (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
            (m) => appendTransactionMessageInstructions(instructions, m),
          );
      const tx = (await signTransactionMessageWithSigners(message as never)) as Parameters<typeof getBase64EncodedWireTransaction>[0];
      const signature = getSignatureFromTransaction(tx);
      await rpc.sendTransaction(getBase64EncodedWireTransaction(tx), { encoding: "base64", preflightCommitment: "confirmed" }).send();
      for (let i = 0; i < 60; i++) {
        await sleep(1_000);
        const s = (await rpc.getSignatureStatuses([signature]).send()).value[0];
        if (s?.err) throw new Error(`${step}: ${signature} thất bại`);
        if (s?.confirmationStatus === "confirmed" || s?.confirmationStatus === "finalized") {
          steps.push({ step, signature });
          console.info(`${step}: ${signature}`);
          return save();
        }
      }
      throw new Error(`${step}: chưa thấy xác nhận cho ${signature}`);
    }
    const env = { ...process.env, LOCAL_DIR: DIR!, FALCON_PASSPHRASE: process.env.FALCON_PASSPHRASE || "diễn tập devnet", FALCON_GUARDIAN_RPC: RPC };
    const cli = (tool: string, ...args: string[]) => spawnSync(join(BIN!, tool), args, { env, encoding: "utf8", input: "" });

    // Chuẩn bị: hai khoá Falcon, tài khoản Vector (giao dịch v1), Guard threshold 2, mint trong Guard.
    const pubs = ["guardian-1", "guardian-2"].map((name) => {
      const made = cli("falcon-keygen", "new", name);
      if (made.status !== 0) throw new Error(made.stderr);
      return parseGuardianPub(readFileSync(join(DIR!, "keys", `${name}.pub.json`), "utf8"));
    });
    for (const pub of pubs) await send(`Tạo tài khoản Vector ${pub.name}`, buildVectorInitialize(pub.identity, payer.address), true);
    const guardId = await nextGuardId(counted, payer.address);
    const { guard, authority, instruction: init } = await buildInitGuard(payer, guardId, {
      operator: operator.address,
      guardians: pubs.map((p) => p.vectorAddress),
      threshold: 2,
      operatorDelay: 60n,
      guardianDelay: 0n, fastTrackThreshold: 0,
    });
    const mint = await drillMintAddress(payer.address, guardId);
    Object.assign(report, {
      guard, authority, mint, guardians: pubs.map((p) => p.vectorAddress),
      payer: payer.address, operatorCu: operator.address, operatorMoi: fresh.address,
    });
    await send("Tạo mint, tạo Guard, đưa mint authority vào Guard", [
      getCreateAccountWithSeedInstruction({
        payer, newAccount: mint, base: payer.address, seed: `qe-drill-${guardId}`, amount: MINT_RENT, space: 82n, programAddress: TOKEN_PROGRAM_ADDRESS,
      }),
      getInitializeMint2Instruction({ mint, decimals: 0, mintAuthority: payer.address }),
      init,
      await buildAdoptMint(guard, mint, TOKEN_PROGRAM_ADDRESS, payer, TokenAuthority.MintTokens),
    ]);

    // buildAttackProposal lấy operator làm payer; ở đây ví trả phí trả rent thay.
    const attack = async (index: bigint) => {
      const { instruction } = await buildAttackProposal(guard, index, operator, mint);
      const accounts = (instruction.accounts as unknown as Array<{ address: Address; signer?: KeyPairSigner }>).map((a, i) =>
        i === 3 ? { ...a, address: payer.address, signer: payer } : a,
      );
      return { ...instruction, accounts } as unknown as Instruction;
    };
    await send("Khoá operator bị lộ đề xuất chiếm mint authority", [await attack(0n)]);
    const attackedAt = Date.now();

    const guardian = (step: string, command: string, name: string, confirm: string, ...extra: string[]) => {
      const r = cli("falcon-guardian", command, name, "--guard", guard, "--payer", join(DIR!, "payer.json"), "--confirm", confirm.slice(-4), ...extra);
      if (r.status !== 0) throw new Error(`${step}: ${r.stderr}`);
      const signature = /Đã xác nhận: (\S+)/.exec(r.stdout)![1];
      const cu = Number(/Mô phỏng đạt: (\d+) CU/.exec(r.stdout)![1]);
      steps.push({ step: `${step} (${cu} CU)`, signature });
      console.info(`${step}: ${signature} (${cu} CU)`);
      save();
    };
    const read = async () => (await loadGuard(counted, guard))!;
    guardian("Guardian 1 (Falcon) lockdown", "lockdown", "guardian-1", guard);
    expect((await read()).mode).toBe(MODE_LOCKDOWN);

    await sleep(Math.max(0, 70_000 - (Date.now() - attackedAt))); // quá time lock 60 giây
    const blocked = await simulate(counted, payer.address, [await buildAttackExecute(guard, 0n, mint)]);
    expect(blocked).toMatchObject({ ok: false, code: 6006 });

    guardian("Guardian 1 (Falcon) đề xuất Unlock", "unlock", "guardian-1", fresh.address, "--new-operator", fresh.address);
    const unlock = [await buildUnlockExecute(guard, await findProposalPda(guard, 1n))];
    expect(await simulate(counted, payer.address, unlock)).toMatchObject({ ok: false, code: 6008 }); // mới 1/2 phiếu
    guardian("Guardian 2 (Falcon) duyệt", "approve", "guardian-2", fresh.address, "--proposal", "1");
    await send("Thực thi Unlock", unlock);

    const after = await read();
    expect(after.mode).toBe(MODE_NORMAL);
    expect(after.operator).toBe(fresh.address);
    expect(await simulate(counted, payer.address, [await attack(2n)])).toMatchObject({ ok: false, code: 6000 });
    expect(await simulate(counted, payer.address, [await buildAttackExecute(guard, 0n, mint)])).toMatchObject({ ok: false, code: 6006 });
    const held = await verifyProtected(
      counted,
      { kind: "mint", address: mint, tokenProgram: TOKEN_PROGRAM_ADDRESS, authorityType: TokenAuthority.MintTokens },
      authority,
    );
    expect(held.status).toBe("protected");
    report.ketQua = "đạt: đề xuất cũ 6006, khoá operator cũ 6000, mint authority vẫn là Authority PDA";
    save();
    console.info(JSON.stringify(report, null, 2));
  }, 240_000);
});
