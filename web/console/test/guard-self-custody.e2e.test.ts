// Diễn tập trên validator local: Guard giữ upgrade authority của CHÍNH NÓ, guardian ký bằng Falcon-512.
// KHÔNG chạy trên devnet: kịch bản broken cố ý cài bản hỏng và làm mất program Guard.
// SCENARIO=attack (mặc định): operator bị lộ khoá, guardian lockdown. SCENARIO=broken: đủ phiếu cho một bản hỏng.
//   GUARD_UPGRADE_AUTHORITY=<ví> DRILL_FIXTURES=<thư mục> bash e2e/start-validator.sh
//   FALCON_BIN=<thư mục binary> DRILL_DIR=<thư mục mới> DRILL_WALLET=<{pkcs8, publicKey} của ví trên> \
//     GUARD_SO_A=<bản devnet đang chạy> GUARD_SO_B=<bản production> BROKEN_SO=<program khác, nhỏ> \
//     npx vitest run test/guard-self-custody.e2e.test.ts     (cần `solana` trong PATH)
import { spawnSync } from "node:child_process";
import { createPrivateKey, generateKeyPairSync, sign as edSign } from "node:crypto";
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
  getAddressEncoder,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
import {
  AUTHORITY_GUARD_PROGRAM_ADDRESS,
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

const { FALCON_BIN: BIN, DRILL_DIR: DIR, DRILL_WALLET: WALLET, GUARD_SO_A, GUARD_SO_B, BROKEN_SO } = process.env;
const RPC = process.env.E2E_RPC || "http://127.0.0.1:8899";
const DAY = 86_400;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Giao dịch legacy ghép tay. @solana/kit từ chối program vừa được gọi vừa writable, mà Guard tự nâng cấp thì đúng như vậy;
 * runtime cho phép khi loader v3 có trong giao dịch.
 */
function rawTransaction(secret: Uint8Array, payer: string, blockhash: string, instructions: Instruction[]) {
  const roles = new Map<string, number>([[payer, 1]]);
  for (const ix of instructions) {
    for (const a of ix.accounts ?? []) roles.set(a.address, (roles.get(a.address) ?? 0) | (a.role === AccountRole.WRITABLE || a.role === AccountRole.WRITABLE_SIGNER ? 1 : 0));
    roles.set(ix.programAddress, roles.get(ix.programAddress) ?? 0);
  }
  const keys = [payer, ...[...roles.keys()].filter((k) => k !== payer).sort((a, b) => roles.get(b)! - roles.get(a)!)];
  const encode = getAddressEncoder();
  const message = Buffer.from([
    1, 0, keys.filter((k) => !roles.get(k)).length, keys.length, ...keys.flatMap((k) => [...encode.encode(address(k))]),
    ...encode.encode(address(blockhash)), instructions.length,
    ...instructions.flatMap((ix) => {
      const data = ix.data ?? new Uint8Array();
      if (data.length > 127) throw new Error("dữ liệu lệnh quá dài cho bản ghép tay");
      return [keys.indexOf(ix.programAddress), ix.accounts?.length ?? 0, ...(ix.accounts ?? []).map((a) => keys.indexOf(a.address)), data.length, ...data];
    }),
  ]);
  const key = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), secret.subarray(0, 32)]), format: "der", type: "pkcs8" });
  return Buffer.concat([Buffer.from([1]), edSign(null, message, key), message]).toString("base64");
}

describe.runIf(BIN && DIR && WALLET && GUARD_SO_A && GUARD_SO_B && BROKEN_SO)("Guard tự giữ upgrade authority của chính nó", () => {
  it("tự nâng cấp hai lần bằng 2/3 Falcon, rồi chặn được operator bị lộ khoá (attack) hoặc hỏng hẳn vì cài nhầm bản lỗi (broken)", async () => {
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
    const payerBytes = new Uint8Array([...raw.pkcs8.slice(-32), ...raw.publicKey]);
    const payer = await keypair("payer", payerBytes);
    const operator = await generate("operator");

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
      await rpc.sendTransaction(getBase64EncodedWireTransaction(tx), { encoding: "base64", preflightCommitment: "confirmed" }).send();
      await confirmed(step, getSignatureFromTransaction(tx));
    }
    async function confirmed(step: string, signature: ReturnType<typeof getSignatureFromTransaction>) {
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

    if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(RPC)) throw new Error("Chỉ chạy trên validator local");
    const SELF = AUTHORITY_GUARD_PROGRAM_ADDRESS;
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
    const programData = await findProgramDataAddress(SELF);
    const read = async () => {
      const data = await account(programData);
      return { slot: data.readBigUInt64LE(4), authority: getAddressDecoder().decode(data.subarray(13, 45)), code: data.subarray(45) };
    };
    const runs = async (file: string) => {
      const so = readFileSync(file);
      const { code } = await read();
      return code.subarray(0, so.length).equals(so) && code.subarray(so.length).every((b) => b === 0);
    };
    expect((await read()).authority).toBe(payer.address);
    expect(await runs(GUARD_SO_A!)).toBe(true);
    await send("Tạo Guard và giao upgrade authority của chính Guard", [init, await buildAdoptProgram(guard, SELF, payer)]);
    expect((await read()).authority).toBe(authority);

    // Ví cũ không nâng cấp được nữa.
    const old = spawnSync("solana", ["program", "set-upgrade-authority", SELF, "--new-upgrade-authority", payer.address, "--skip-new-upgrade-authority-signer-check", "-u", RPC, "-k", join(DIR!, "payer.json")], { encoding: "utf8", input: "" });
    expect(old.status).not.toBe(0);

    async function propose(index: bigint, so: string) {
      const buffer = address(/Buffer: (\S+)/.exec(solana("Ghi buffer", "program", "write-buffer", so))![1]!);
      solana("Giao buffer", "program", "set-buffer-authority", buffer, "--new-buffer-authority", authority);
      const action: ActionArgs = { __kind: "UpgradeProgram", program: SELF, buffer, spill: payer.address };
      const proposal = await findProposalPda(guard, index);
      await send(`Operator đề xuất #${index}`, [
        withRemainingAccounts(getProposeInstruction({ guard, proposal, proposer: operator, payer, action }), [{ address: buffer, role: AccountRole.READONLY }]) as Instruction,
      ]);
      const execute = withRemainingAccounts(getExecuteInstruction({ guard, proposal, authority }), await executeRemainingAccounts(action)) as Instruction;
      const wire = async () => {
        const { value } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
        return rawTransaction(payerBytes, payer.address, value.blockhash, [execute]) as Parameters<typeof rpc.sendTransaction>[0];
      };
      return {
        buffer, proposal, index,
        try: async () => (await rpc.simulateTransaction(await wire(), { encoding: "base64", commitment: "confirmed" }).send()).value,
        run: async (step: string) => confirmed(step, await rpc.sendTransaction(await wire(), { encoding: "base64", preflightCommitment: "confirmed" }).send()),
      };
    }
    type Upgrade = Awaited<ReturnType<typeof propose>>;
    const guardian = (command: string, name: string, confirm: string, ...extra: string[]) => {
      const r = cli("falcon-guardian", command, name, "--guard", guard, "--payer", join(DIR!, "payer.json"), "--confirm", confirm.slice(-4), ...extra);
      if (r.status !== 0) throw new Error(`${command} ${name}: ${r.stderr}`);
      console.info(`${name} (Falcon) ${command}: đạt`);
    };
    const approve = (name: string, u: Upgrade) => guardian("approve", name, u.buffer, "--proposal", String(u.index));
    const code = (v: Awaited<ReturnType<Upgrade["try"]>>) => /custom program error: 0x([0-9a-f]+)/i.exec((v.logs ?? []).join("\n"))?.[1];
    const hex = (n: number) => n.toString(16);

    // Lần 1: bản A tự thay mình bằng bản B. Lần 2: bản B (code mới) tự thay lại bằng bản A.
    for (const [index, so, label] of [[0n, GUARD_SO_B!, "A sang B"], [1n, GUARD_SO_A!, "B sang A"]] as const) {
      const before = await read();
      const u = await propose(index, so);
      approve("guardian-1", u);
      expect(code(await u.try())).toBe(hex(6007)); // 1/3 phiếu: phải chờ 24 giờ
      approve("guardian-3", u);
      const sim = await u.try();
      expect(sim.err, (sim.logs ?? []).join("\n")).toBeNull();
      await u.run(`Guard tự nâng cấp, ${label} (${sim.unitsConsumed} CU)`);
      await sleep(1_500); // code mới có hiệu lực từ slot sau
      const after = await read();
      expect(after.slot).toBeGreaterThan(before.slot);
      expect(after.authority).toBe(authority);
      expect(await runs(so)).toBe(true);
      expect(getProposalDecoder().decode(await account(u.proposal)).fastTrack).toBe(true);
    }

    if (process.env.SCENARIO !== "broken") {
      // Lộ khoá operator: đề xuất cài code lạ vào Guard, một guardian Falcon lockdown là chặn được.
      const attack = await propose(2n, BROKEN_SO!);
      guardian("lockdown", "guardian-2", guard);
      const blocked = await attack.try();
      expect(blocked.err).not.toBeNull();
      expect(code(blocked)).not.toBe(hex(6007)); // bị chặn vì lockdown, không phải vì chưa tới giờ
      console.info(`Sau lockdown, đề xuất của kẻ tấn công lỗi 0x${code(blocked)}`);
      expect(await runs(GUARD_SO_A!)).toBe(true);
      expect((await read()).authority).toBe(authority);
      report.ketQua = "đạt: hai lần tự nâng cấp, tấn công bị chặn";
    } else {
      // Mặt trái: đủ phiếu cho một bản hỏng thì Guard không tự sửa được nữa.
      const bad = await propose(2n, BROKEN_SO!);
      approve("guardian-1", bad);
      approve("guardian-2", bad);
      await bad.run("Guard tự cài bản hỏng");
      await sleep(1_500);
      expect(await runs(BROKEN_SO!)).toBe(true);
      expect((await read()).authority).toBe(authority); // quyền kẹt ở PDA mà không còn code nào ký thay được
      const stuck = cli("falcon-guardian", "lockdown", "guardian-1", "--guard", guard, "--payer", join(DIR!, "payer.json"), "--confirm", guard.slice(-4));
      expect(stuck.status).not.toBe(0);
      report.ketQua = "đạt: bản hỏng làm mất program Guard vĩnh viễn";
    }
    save();
    console.info(report.ketQua);
  }, 300_000);
});
