// Diễn tập C9 chạy trọn trên LiteSVM với file .so thật: Guard (build --features devnet), Vector, verifier Falcon-512.
// Chỉ chạy khi có DRILL_FIXTURES (thư mục chứa authority_guard.so, vector.so, falcon512.so); LiteSVM npm không có bản Windows.
// Chạy: xem web/console/README.md, mục "Test diễn tập".
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  appendTransactionMessageInstructions,
  createTransactionMessage,
  generateKeyPairSigner,
  getAddressEncoder,
  lamports,
  pipe,
  setTransactionMessageConfig,
  setTransactionMessageFeePayerSigner,
  signTransactionMessageWithSigners,
  getTransactionEncoder,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
import {
  AUTHORITY_GUARD_PROGRAM_ADDRESS,
  MODE_LOCKDOWN,
  MODE_NORMAL,
  decodeGuard,
  findProposalPda,
} from "@quantum-exposure/authority-guard-client";
import {
  ATTACKER,
  DEMO_GUARDIAN,
  DRILL_NEW_OPERATOR,
  FALCON_VERIFIER,
  VECTOR_PROGRAM,
  buildAttackExecute,
  buildAttackProposal,
  buildDemoVectorInitialize,
  buildDrillSetup,
  buildGuardianLockdown,
  buildGuardianUnlock,
} from "@/lib/drill";
import { buildUnlockExecute } from "@/lib/recover";

const FIXTURES = process.env.DRILL_FIXTURES;
const START = 1_800_000_000n;

describe.runIf(FIXTURES)("C9: diễn tập lockdown trên LiteSVM với Vector + Falcon thật", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let svm: any;
  let wallet: KeyPairSigner;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let mod: any;

  async function send(instructions: Instruction[]): Promise<{ code: number | null; size: number; logs: string }> {
    const tx = await pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayerSigner(wallet, m),
      (m) => svm.setTransactionMessageLifetimeUsingLatestBlockhash(m),
      (m) => appendTransactionMessageInstructions(instructions, m),
      (m) => signTransactionMessageWithSigners(m as never),
    );
    const size = getTransactionEncoder().encode(tx as never).length;
    const result = svm.sendTransaction(tx);
    svm.expireBlockhash();
    if (!(result instanceof mod.FailedTransactionMetadata)) return { code: null, size, logs: "" };
    const inner = result.err().err?.();
    return { code: typeof inner?.code === "number" ? inner.code : -1, size, logs: result.meta().prettyLogs() };
  }

  /** Giao dịch v1 (SIMD-0385): hạn mức nằm trong message config, không có lệnh ComputeBudget. */
  async function sendV1(instructions: Instruction[]): Promise<{ code: number | null; size: number; logs: string }> {
    const tx = await pipe(
      createTransactionMessage({ version: 1 }),
      (m) => setTransactionMessageFeePayerSigner(wallet, m),
      (m) => svm.setTransactionMessageLifetimeUsingLatestBlockhash(m),
      (m) => appendTransactionMessageInstructions(instructions, m),
      (m) => setTransactionMessageConfig({ computeUnitLimit: 400_000, loadedAccountsDataSizeLimit: 256 * 1024 }, m as never),
      (m) => signTransactionMessageWithSigners(m as never),
    );
    const size = getTransactionEncoder().encode(tx as never).length;
    const result = svm.sendTransaction(tx);
    svm.expireBlockhash();
    if (!(result instanceof mod.FailedTransactionMetadata)) return { code: null, size, logs: "" };
    const inner = result.err().err?.();
    return { code: typeof inner?.code === "number" ? inner.code : -1, size, logs: result.meta().prettyLogs() };
  }

  async function setupWorld() {
    mod = await import("litesvm");
    svm = new mod.LiteSVM();
    svm.addProgramFromFile(AUTHORITY_GUARD_PROGRAM_ADDRESS, join(FIXTURES!, "authority_guard.so"));
    svm.addProgramFromFile(VECTOR_PROGRAM, join(FIXTURES!, "vector.so"));
    svm.addProgramFromFile(FALCON_VERIFIER, join(FIXTURES!, "falcon512.so"));
    const clock = svm.getClock();
    clock.unixTimestamp = START;
    svm.setClock(clock);
    wallet = await generateKeyPairSigner();
    svm.airdrop(wallet.address, lamports(10_000_000_000n));

    // Tài khoản Vector của khoá demo: tạo bằng lệnh Initialize thật trong giao dịch v1, như Console làm trên devnet (C11).
    const created = await sendV1(buildDemoVectorInitialize(wallet.address));
    expect(created.code, created.logs).toBeNull();
    expect(created.size).toBeGreaterThan(1232);
    expect(created.size).toBeLessThanOrEqual(4096);
    const account = svm.getAccount(DEMO_GUARDIAN);
    expect(account.programAddress ?? account.owner).toBe(VECTOR_PROGRAM);
    expect(account.data.length).toBe(112 + 1024);
    console.info(`[drill] tạo tài khoản Vector demo bằng giao dịch v1: ${created.size} byte`);
  }

  const nonceOf = () => new Uint8Array(svm.getAccount(DEMO_GUARDIAN).data.slice(0, 32));
  const validUntil = () => svm.getClock().slot + 300n; // như DEFAULT_VALID_SLOTS của Vector 2.0
  const guardOf = (guard: Address) => decodeGuard({ ...svm.getAccount(guard), address: guard } as never).data;
  const mintAuthority = (mint: Address) => {
    const d: Uint8Array = svm.getAccount(mint).data;
    return d[0] === 1 ? (d.slice(4, 36) as Uint8Array) : null;
  };

  it("chuẩn bị → kẻ tấn công đề xuất → guardian Falcon lockdown → thực thi bị từ chối → quyền vẫn trong Guard", async () => {
    await setupWorld();
    const { guard, authority, mint, instructions } = await buildDrillSetup(wallet, 0n, wallet.address);
    const setup = await send(instructions);
    expect(setup.code, setup.logs).toBeNull();
    const enc = getAddressEncoder();
    expect(mintAuthority(mint)).toEqual(new Uint8Array(enc.encode(authority)));
    expect(guardOf(guard).operatorDelay).toBe(60n);

    const index = guardOf(guard).proposalCount;
    const { instruction: propose } = await buildAttackProposal(guard, index, wallet, mint);
    expect((await send([propose])).code).toBeNull();

    const before = nonceOf();
    const lockdown = await buildGuardianLockdown(guard, before, wallet.address, validUntil());
    const sent = await send(lockdown);
    expect(sent.code, sent.logs).toBeNull();
    expect(guardOf(guard).mode).toBe(MODE_LOCKDOWN);
    expect(nonceOf()).not.toEqual(before); // Advance đã chuyển nonce: chữ ký cũ không dùng lại được.
    expect(sent.size).toBeLessThanOrEqual(1232);
    console.info(`[drill] lockdown qua Vector: ${sent.size} byte`);

    const clock = svm.getClock();
    clock.unixTimestamp += 61n;
    clock.slot += 10n;
    svm.setClock(clock);
    const attack = await send([await buildAttackExecute(guard, index, mint)]);
    expect([6003, 6006]).toContain(attack.code);
    expect(mintAuthority(mint)).toEqual(new Uint8Array(enc.encode(authority)));
    expect(mintAuthority(mint)).not.toEqual(new Uint8Array(enc.encode(ATTACKER)));
  });

  it("AC10: Unlock kèm operator mới; khoá cũ và đề xuất cũ đều vô hiệu, quyền vẫn trong Guard", async () => {
    await setupWorld();
    const { guard, authority, mint, instructions } = await buildDrillSetup(wallet, 0n, wallet.address);
    expect((await send(instructions)).code).toBeNull();
    expect((await send([(await buildAttackProposal(guard, 0n, wallet, mint)).instruction])).code).toBeNull();
    expect((await send(await buildGuardianLockdown(guard, nonceOf(), wallet.address, validUntil()))).code).toBeNull();

    // Unlock với chính operator đã lộ: program từ chối (G2).
    const same = await send(await buildGuardianUnlock(guard, 1n, wallet.address, nonceOf(), wallet.address, validUntil()));
    expect(same.code, same.logs).toBe(6023);

    const unlock = await send(await buildGuardianUnlock(guard, 1n, DRILL_NEW_OPERATOR, nonceOf(), wallet.address, validUntil()));
    expect(unlock.code, unlock.logs).toBeNull();
    expect(unlock.size).toBeLessThanOrEqual(1232);
    console.info(`[drill] propose Unlock qua Vector: ${unlock.size} byte`);
    const done = await send([await buildUnlockExecute(guard, await findProposalPda(guard, 1n))]);
    expect(done.code, done.logs).toBeNull();
    expect(guardOf(guard).mode).toBe(MODE_NORMAL);
    expect(guardOf(guard).operator).toBe(DRILL_NEW_OPERATOR);

    // Hết time lock của đề xuất cũ, khoá cũ thử cả hai đường.
    const clock = svm.getClock();
    clock.unixTimestamp += 61n;
    clock.slot += 10n;
    svm.setClock(clock);
    expect((await send([(await buildAttackProposal(guard, 2n, wallet, mint)).instruction])).code).toBe(6000);
    expect((await send([await buildAttackExecute(guard, 0n, mint)])).code).toBe(6006);
    expect(mintAuthority(mint)).toEqual(new Uint8Array(getAddressEncoder().encode(authority)));
  });

  it("đối chứng: không ai lockdown thì hết time lock kẻ tấn công lấy được mint authority", async () => {
    await setupWorld();
    const { guard, mint, instructions } = await buildDrillSetup(wallet, 0n, wallet.address);
    expect((await send(instructions)).code).toBeNull();
    const index = guardOf(guard).proposalCount;
    expect((await send([(await buildAttackProposal(guard, index, wallet, mint)).instruction])).code).toBeNull();
    expect((await send([await buildAttackExecute(guard, index, mint)])).code).toBe(6007); // chưa hết time lock
    const clock = svm.getClock();
    clock.unixTimestamp += 61n;
    clock.slot += 10n;
    svm.setClock(clock);
    const r = await send([await buildAttackExecute(guard, index, mint)]);
    expect(r.code, r.logs).toBeNull();
    expect(mintAuthority(mint)).toEqual(new Uint8Array(getAddressEncoder().encode(ATTACKER)));
  });

  it("chữ ký Falcon trên nonce cũ bị Vector từ chối (không phát lại được)", async () => {
    await setupWorld();
    const { guard, instructions } = await buildDrillSetup(wallet, 0n, wallet.address);
    expect((await send(instructions)).code).toBeNull();
    const stale = await buildGuardianLockdown(guard, new Uint8Array(32).fill(9), wallet.address, validUntil());
    expect((await send(stale)).code).not.toBeNull();
    expect(guardOf(guard).mode).not.toBe(MODE_LOCKDOWN);
  });

  it("chữ ký Falcon đã quá hạn (validUntil) bị Vector 2.0 từ chối", async () => {
    await setupWorld();
    const { guard, instructions } = await buildDrillSetup(wallet, 0n, wallet.address);
    expect((await send(instructions)).code).toBeNull();
    const expired = await buildGuardianLockdown(guard, nonceOf(), wallet.address, svm.getClock().slot - 1n);
    expect((await send(expired)).code).not.toBeNull();
    expect(guardOf(guard).mode).not.toBe(MODE_LOCKDOWN);
    // Cùng nonce, còn hạn: chạy được.
    const fresh = await buildGuardianLockdown(guard, nonceOf(), wallet.address, validUntil());
    const sent = await send(fresh);
    expect(sent.code, sent.logs).toBeNull();
    expect(guardOf(guard).mode).toBe(MODE_LOCKDOWN);
  });
});
