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
  getProgramDerivedAddress,
  lamports,
  pipe,
  setTransactionMessageFeePayerSigner,
  signTransactionMessageWithSigners,
  getTransactionEncoder,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  AUTHORITY_GUARD_PROGRAM_ADDRESS,
  MODE_LOCKDOWN,
  decodeGuard,
} from "@quantum-exposure/authority-guard-client";
import {
  ATTACKER,
  DEMO_GUARDIAN,
  FALCON_VERIFIER,
  VECTOR_PROGRAM,
  buildAttackExecute,
  buildAttackProposal,
  buildDrillSetup,
  buildGuardianLockdown,
  hexToBytes,
} from "@/lib/drill";
import { DEMO_IDENTITY_HEX } from "@/lib/drill-key";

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

    // Tài khoản Vector của khoá demo, như sau Initialize (đội tạo một lần trên devnet bằng giao dịch V1).
    const identity = hexToBytes(DEMO_IDENTITY_HEX);
    const enc = getAddressEncoder();
    const seed = sha256(new Uint8Array([...enc.encode(FALCON_VERIFIER), ...identity]));
    const [vector, bump] = await getProgramDerivedAddress({ programAddress: VECTOR_PROGRAM, seeds: ["vector", seed] });
    expect(vector).toBe(DEMO_GUARDIAN);
    const [, systemBump] = await getProgramDerivedAddress({ programAddress: VECTOR_PROGRAM, seeds: [enc.encode(vector)] });
    const data = new Uint8Array(112 + identity.length);
    data.fill(7, 0, 32); // nonce
    data.set(seed, 32);
    data.set(enc.encode(FALCON_VERIFIER), 64);
    data[104] = bump;
    data[105] = systemBump;
    new DataView(data.buffer).setUint16(106, identity.length, true);
    data.set(identity, 112);
    svm.setAccount({
      address: DEMO_GUARDIAN,
      lamports: lamports(100_000_000n),
      programAddress: VECTOR_PROGRAM,
      executable: false,
      space: BigInt(data.length),
      data,
    });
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
    const { guard, authority, mint, instructions } = await buildDrillSetup(wallet, 0n);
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

  it("đối chứng: không ai lockdown thì hết time lock kẻ tấn công lấy được mint authority", async () => {
    await setupWorld();
    const { guard, mint, instructions } = await buildDrillSetup(wallet, 0n);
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
    const { guard, instructions } = await buildDrillSetup(wallet, 0n);
    expect((await send(instructions)).code).toBeNull();
    const stale = await buildGuardianLockdown(guard, new Uint8Array(32).fill(9), wallet.address, validUntil());
    expect((await send(stale)).code).not.toBeNull();
    expect(guardOf(guard).mode).not.toBe(MODE_LOCKDOWN);
  });

  it("chữ ký Falcon đã quá hạn (validUntil) bị Vector 2.0 từ chối", async () => {
    await setupWorld();
    const { guard, instructions } = await buildDrillSetup(wallet, 0n);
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
