// Diễn tập vá khẩn cấp: time lock 24 giờ, 2/3 guardian Falcon-512 duyệt là bản nâng cấp của operator chạy ngay.
// Guardian thứ ba vắng mặt. Chạy được trên devnet; deploy một program thử nhỏ (PROGRAM_SO) và giao nó cho Guard.
//   FALCON_BIN=<thư mục binary> DRILL_DIR=<thư mục mới> DRILL_WALLET=<{pkcs8, publicKey}> PROGRAM_SO=<file .so nhỏ> \
//     E2E_RPC=<rpc> npx vitest run test/falcon-hotfix.e2e.test.ts     (cần `solana` trong PATH)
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
  address,
  AccountRole,
  getAddressDecoder,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
import {
  LOADER_V3,
  executeRemainingAccounts,
  findProgramDataAddress,
  findProposalPda,
  getExecuteInstruction,
  getProposalDecoder,
  getProposeInstruction,
  withRemainingAccounts,
  type ActionArgs,
} from "@quantum-exposure/authority-guard-client";
import { simulate } from "@/lib/drill";
import { buildAdoptProgram, buildInitGuard, nextGuardId } from "@/lib/guard";
import type { CountedRpc } from "@/lib/rpc";
import { v1Message } from "@/lib/send";
import { buildVectorInitialize, parseGuardianPub } from "@/lib/vector-account";

const { FALCON_BIN: BIN, DRILL_DIR: DIR, DRILL_WALLET: WALLET, PROGRAM_SO } = process.env;
const RPC = process.env.E2E_RPC || "http://127.0.0.1:8899";
const DAY = 86_400;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.runIf(BIN && DIR && WALLET && PROGRAM_SO)("vá khẩn cấp với guardian Falcon thật", () => {
  it("2/3 chữ ký Falcon bỏ qua được time lock 24 giờ, 1/3 thì không", async () => {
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
    const [operator, programKey] = [await generate("operator"), await generate("program")];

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

    const solana = (step: string, ...args: string[]) => {
      const r = spawnSync("solana", [...args, "-u", RPC, "-k", join(DIR!, "payer.json"), "--commitment", "confirmed"], { encoding: "utf8", input: "" });
      if (r.status !== 0) throw new Error(`${step}: ${r.stderr}`);
      return r.stdout;
    };
    const account = async (a: string) => {
      const { value } = await rpc.getAccountInfo(address(a), { encoding: "base64", commitment: "confirmed" }).send();
      if (!value) throw new Error(`Không có account ${a}`);
      return Buffer.from(value.data[0], "base64");
    };

    // Chuẩn bị: ba khoá Falcon, Guard time lock 24 giờ, vá khẩn cấp cần 2 phiếu; một program thử do Guard giữ.
    const pubs = ["guardian-1", "guardian-2", "guardian-3"].map((name) => {
      const made = cli("falcon-keygen", "new", name);
      if (made.status !== 0) throw new Error(made.stderr);
      return parseGuardianPub(readFileSync(join(DIR!, "keys", `${name}.pub.json`), "utf8"));
    });
    for (const pub of pubs) await send(`Tạo tài khoản Vector ${pub.name}`, buildVectorInitialize(pub.identity, payer.address), true);
    const { guard, authority, instruction: init } = await buildInitGuard(payer, await nextGuardId(counted, payer.address), {
      operator: operator.address, guardians: pubs.map((p) => p.vectorAddress), threshold: 2,
      operatorDelay: BigInt(DAY), guardianDelay: 0n, fastTrackThreshold: 2,
    });
    const program = programKey.address;
    Object.assign(report, { guard, authority, program, guardians: pubs.map((p) => p.vectorAddress), payer: payer.address, operator: operator.address });
    save();
    solana("Deploy program thử", "program", "deploy", PROGRAM_SO!, "--program-id", join(DIR!, "program.json"));
    await send("Tạo Guard (time lock 24 giờ, vá khẩn cấp 2/3) và giao upgrade authority", [init, await buildAdoptProgram(guard, program, payer)]);

    const programData = await findProgramDataAddress(program);
    const read = async () => {
      const data = await account(programData);
      return { slot: data.readBigUInt64LE(4), authority: getAddressDecoder().decode(data.subarray(13, 45)) };
    };
    const before = await read();
    expect(before.authority).toBe(authority);

    const buffer = address(/Buffer: (\S+)/.exec(solana("Ghi buffer", "program", "write-buffer", PROGRAM_SO!))![1]!);
    solana("Giao buffer cho Guard", "program", "set-buffer-authority", buffer, "--new-buffer-authority", authority);
    const action: ActionArgs = { __kind: "UpgradeProgram", program, buffer, spill: payer.address };
    const proposal = await findProposalPda(guard, 0n);
    await send("Operator đề xuất bản vá", [
      withRemainingAccounts(getProposeInstruction({ guard, proposal, proposer: operator, payer, action }), [
        { address: buffer, role: AccountRole.READONLY },
      ]) as Instruction,
    ]);
    const execute = [
      withRemainingAccounts(getExecuteInstruction({ guard, proposal, authority }), await executeRemainingAccounts(action)) as Instruction,
    ];

    const approve = (name: string) => {
      const r = cli("falcon-guardian", "approve", name, "--guard", guard, "--payer", join(DIR!, "payer.json"), "--confirm", buffer.slice(-4), "--proposal", "0");
      if (r.status !== 0) throw new Error(`${name}: ${r.stderr}`);
      const signature = /Đã xác nhận: (\S+)/.exec(r.stdout)![1]!;
      const cu = Number(/Mô phỏng đạt: (\d+) CU/.exec(r.stdout)![1]);
      steps.push({ step: `${name} (Falcon) duyệt (${cu} CU)`, signature });
      console.info(`${name} (Falcon) duyệt: ${signature} (${cu} CU)`);
      save();
    };
    approve("guardian-1");
    expect(await simulate(counted, payer.address, execute)).toMatchObject({ ok: false, code: 6007 }); // mới 1/3 phiếu: vẫn phải chờ
    approve("guardian-2");
    await send("Thực thi bản vá, không chờ 24 giờ", execute);

    const done = getProposalDecoder().decode(await account(proposal));
    expect(done.fastTrack).toBe(true);
    expect(done.eta - done.executedAt).toBeGreaterThan(BigInt(DAY - 600));
    const after = await read();
    expect(after.slot).toBeGreaterThan(before.slot);
    expect(after.authority).toBe(authority);
    report.ketQua = `đạt: bản vá chạy sau ${done.executedAt - done.createdAt} giây thay vì 24 giờ; upgrade authority vẫn là Authority PDA`;
    save();
    console.info(JSON.stringify(report, null, 2));
  }, 300_000);
});
