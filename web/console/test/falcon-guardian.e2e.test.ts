// CLI falcon-guardian (programs/authority-guard/tools) trên local validator, với hai guardian Falcon-512 thật.
// Khoá sinh bằng falcon-keygen vào thư mục tạm; pub.json đọc bằng chính code của Console, nên cũng kiểm hai bên khớp nhau.
// Chạy: bash programs/authority-guard/tools/falcon-guardian/e2e.sh (WSL/Linux).
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  appendTransactionMessageInstructions,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createTransactionMessage,
  generateKeyPairSigner,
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
import { MODE_LOCKDOWN, MODE_NORMAL, findProposalPda, getProposeInstruction } from "@quantum-exposure/authority-guard-client";
import { getCreateAccountWithSeedInstruction } from "@solana-program/system";
import { TOKEN_PROGRAM_ADDRESS, getInitializeMint2Instruction, fetchMint } from "@solana-program/token";
import { generateKeyPairSync } from "node:crypto";
import { drillMintAddress, MINT_RENT } from "@/lib/drill";
import { TokenAuthority, authorityPdaOf, buildAdoptMint, buildInitGuard } from "@/lib/guard";
import { loadGuard } from "@/lib/protect";
import { buildUnlockExecute } from "@/lib/recover";
import type { CountedRpc } from "@/lib/rpc";
import { v1Message } from "@/lib/send";
import { buildVectorInitialize, parseGuardianPub } from "@/lib/vector-account";

const BIN = process.env.FALCON_BIN; // thư mục chứa falcon-keygen và falcon-guardian
const RPC = process.env.E2E_RPC || "http://127.0.0.1:8899";

describe.runIf(BIN)("CLI falcon-guardian trên local validator", () => {
  const rpc = createSolanaRpc(RPC);
  const local = mkdtempSync(join(tmpdir(), "falcon-guardian-"));
  const payerFile = join(local, "payer.json");
  let payer: KeyPairSigner;
  let operator: KeyPairSigner;
  let guard: Address;
  let pubs: ReturnType<typeof parseGuardianPub>[];
  let passphrase = "mật khẩu của test";

  function cli(tool: string, ...args: string[]) {
    const r = spawnSync(join(BIN!, tool), args, { env: { ...process.env, LOCAL_DIR: local, FALCON_PASSPHRASE: passphrase, FALCON_GUARDIAN_RPC: RPC }, encoding: "utf8", input: "" });
    return { ok: r.status === 0, out: r.stdout, err: r.stderr };
  }
  const guardian = (command: string, name: string, confirm: string, ...extra: string[]) =>
    cli("falcon-guardian", command, name, "--guard", guard, "--payer", payerFile, "--confirm", confirm.slice(-4), ...extra);
  const read = async () => (await loadGuard(rpc as unknown as CountedRpc, guard))!;

  async function submit(tx: Parameters<typeof getBase64EncodedWireTransaction>[0]) {
    await rpc.sendTransaction(getBase64EncodedWireTransaction(tx), { encoding: "base64", preflightCommitment: "confirmed" }).send();
    const signature = getSignatureFromTransaction(tx);
    for (let i = 0; i < 60; i++) {
      const s = (await rpc.getSignatureStatuses([signature]).send()).value[0];
      if (s?.err) throw new Error("giao dịch thất bại");
      if (s?.confirmationStatus === "confirmed" || s?.confirmationStatus === "finalized") return;
      await new Promise((r) => setTimeout(r, 300));
    }
    throw new Error("hết giờ");
  }
  async function send(signer: KeyPairSigner, instructions: Instruction[], v1 = false) {
    const { value: blockhash } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
    if (v1) {
      const limits = { computeUnitLimit: 400_000, loadedAccountsDataSizeLimit: 256 * 1024 };
      const message = setTransactionMessageConfig(limits, v1Message(signer, blockhash, instructions));
      return submit((await signTransactionMessageWithSigners(message as never)) as never);
    }
    return submit(
      await signTransactionMessageWithSigners(
        pipe(
          createTransactionMessage({ version: 0 }),
          (m) => setTransactionMessageFeePayerSigner(signer, m),
          (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
          (m) => appendTransactionMessageInstructions(instructions, m),
        ),
      ),
    );
  }

  beforeAll(async () => {
    const pair = generateKeyPairSync("ed25519");
    const bytes = new Uint8Array([
      ...pair.privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32),
      ...pair.publicKey.export({ format: "der", type: "spki" }).subarray(-32),
    ]);
    writeFileSync(payerFile, JSON.stringify([...bytes]), { mode: 0o600 });
    payer = await createKeyPairSignerFromBytes(bytes);
    operator = await generateKeyPairSigner();
    const airdrop = rpc as unknown as { requestAirdrop(a: Address, l: bigint, c: object): { send(): Promise<unknown> } };
    for (const to of [payer.address, operator.address]) {
      await airdrop.requestAirdrop(to, 5_000_000_000n, { commitment: "confirmed" }).send();
      while ((await rpc.getBalance(to, { commitment: "confirmed" }).send()).value === 0n) await new Promise((r) => setTimeout(r, 300));
    }
    pubs = ["g1", "g2", "outsider"].map((name) => {
      const made = cli("falcon-keygen", "new", name);
      expect(made.ok, made.err).toBe(true);
      return parseGuardianPub(readFileSync(join(local, "keys", `${name}.pub.json`), "utf8"));
    });
    const built = await buildInitGuard(payer, 0n, {
      operator: operator.address,
      guardians: [pubs[0].vectorAddress, pubs[1].vectorAddress],
      threshold: 2,
      operatorDelay: 60n,
      guardianDelay: 0n, fastTrackThreshold: 0,
    });
    guard = built.guard;
    await send(payer, [built.instruction]);
    // g1 chưa có tài khoản Vector: CLI phải nói rõ thay vì gửi.
    const missing = guardian("lockdown", "g1", guard);
    expect(missing.ok).toBe(false);
    expect(missing.err).toContain("chưa có tài khoản Vector");
    for (const pub of pubs.slice(0, 2)) await send(payer, buildVectorInitialize(pub.identity, payer.address), true);
  }, 60_000);
  afterAll(() => rmSync(local, { recursive: true, force: true }));

  it("huỷ đề xuất, lockdown, Unlock hai chữ ký Falcon, operator mới", async () => {
    // Operator đề xuất, guardian huỷ.
    const proposal = await findProposalPda(guard, 0n);
    await send(operator, [getProposeInstruction({ guard, proposal, proposer: operator, payer: operator, action: { __kind: "Noop" } })]);
    const cancelled = guardian("cancel", "g2", proposal, "--proposal", "0");
    expect(cancelled.ok, cancelled.err).toBe(true);

    // Không ký khi: sai xác nhận, không phải guardian. --dry-run thì không gửi.
    expect(guardian("lockdown", "g1", "0000").err).toContain("xác nhận không khớp");
    expect(guardian("lockdown", "outsider", guard).err).toContain("không phải guardian");
    const dry = guardian("lockdown", "g1", guard, "--dry-run");
    expect(dry.ok, dry.err).toBe(true);
    expect((await read()).mode).toBe(MODE_NORMAL);

    const locked = guardian("lockdown", "g1", guard);
    expect(locked.ok, locked.err).toBe(true);
    expect((await read()).mode).toBe(MODE_LOCKDOWN);

    const fresh = (await generateKeyPairSigner()).address;
    expect(guardian("unlock", "g1", operator.address, "--new-operator", operator.address).err).toContain("khoá mới");
    const proposed = guardian("unlock", "g1", fresh, "--new-operator", fresh);
    expect(proposed.ok, proposed.err).toBe(true);
    const execute = [await buildUnlockExecute(guard, await findProposalPda(guard, 1n))];
    await expect(send(payer, execute)).rejects.toThrow(); // mới 1/2 phiếu

    const status = cli("falcon-guardian", "status", "--guard", guard);
    expect(status.out).toContain("LOCKDOWN");
    expect(status.out).toContain(fresh);
    const approved = guardian("approve", "g2", fresh, "--proposal", "1");
    expect(approved.ok, approved.err).toBe(true);
    expect(approved.out).toContain(fresh);
    console.info(approved.out);

    await send(payer, execute);
    const after = await read();
    expect(after.mode).toBe(MODE_NORMAL);
    expect(after.operator).toBe(fresh);

    // File khoá đã mã hoá; sai mật khẩu thì không ký. Khoá không bao giờ được in ra.
    const file = readFileSync(join(local, "secrets", "falcon", "g1.key"), "utf8").split("\n");
    expect(file[0]).toMatch(/^falcon-key-v1 argon2id/);
    const secret = file[3];
    passphrase = "mật khẩu sai hẳn";
    expect(guardian("lockdown", "g1", guard).err).toContain("sai mật khẩu");
    passphrase = "mật khẩu của test";
    for (const r of [cancelled, dry, locked, proposed, status, approved]) expect(r.out + r.err).not.toContain(secret.slice(0, 32));
  }, 60_000);

  it("lockdown rồi chuyển hẳn mint authority sang khoá mới bằng hai chữ ký Falcon", async () => {
    const built = await buildInitGuard(payer, 1n, {
      operator: operator.address, guardians: [pubs[0].vectorAddress, pubs[1].vectorAddress],
      threshold: 2, operatorDelay: 60n, guardianDelay: 0n, fastTrackThreshold: 0,
    });
    guard = built.guard;
    const mint = await drillMintAddress(payer.address, 1n);
    await send(payer, [
      getCreateAccountWithSeedInstruction({
        payer, newAccount: mint, base: payer.address, seed: "qe-drill-1", amount: MINT_RENT, space: 82n, programAddress: TOKEN_PROGRAM_ADDRESS,
      }),
      getInitializeMint2Instruction({ mint, decimals: 0, mintAuthority: payer.address }),
      built.instruction,
      await buildAdoptMint(guard, mint, TOKEN_PROGRAM_ADDRESS, payer, TokenAuthority.MintTokens),
    ]);
    const holder = async () => (await fetchMint(rpc as never, mint, { commitment: "confirmed" })).data.mintAuthority;
    expect(await holder()).toEqual({ __option: "Some", value: await authorityPdaOf(guard) });

    const fresh = (await generateKeyPairSigner()).address;
    const move = (to: Address, ...extra: string[]) =>
      guardian("move-mint", "g1", to, "--mint", mint, "--authority", "MintTokens", "--new-authority", to, ...extra);
    expect(move(fresh).err).toContain("đang lockdown");
    const locked = guardian("lockdown", "g1", guard);
    expect(locked.ok, locked.err).toBe(true);
    expect(move(operator.address).err).toContain("khoá mới");
    // Cỡ giao dịch dao động theo chữ ký Falcon: lần nào CLI cũng phải ra được giao dịch vừa giới hạn.
    for (let i = 0; i < 5; i++) {
      const dry = move(fresh, "--dry-run");
      expect(dry.ok, dry.err).toBe(true);
      console.info(dry.out.match(/Mô phỏng.*/)?.[0]);
    }
    const proposed = move(fresh);
    expect(proposed.ok, proposed.err).toBe(true);
    expect(proposed.out).toContain("RỜI KHỎI Guard");

    const execute = () => cli("falcon-guardian", "execute", "--guard", guard, "--payer", payerFile, "--proposal", "0");
    expect(execute().err).toContain("chưa đủ phiếu");
    const approved = guardian("approve", "g2", fresh, "--proposal", "0");
    expect(approved.ok, approved.err).toBe(true);
    const done = execute();
    expect(done.ok, done.err).toBe(true);
    expect(await holder()).toEqual({ __option: "Some", value: fresh });
    expect(execute().ok).toBe(false);
  }, 60_000);
});
