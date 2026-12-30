// C11: tài khoản Vector của guardian từ file công khai, giao dịch v1 (plan mục 4d).
import { describe, expect, it } from "vitest";
import {
  appendTransactionMessageInstructions,
  compileTransaction,
  createNoopSigner,
  createTransactionMessage,
  getTransactionSize,
  pipe,
  setTransactionMessageConfig,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Blockhash,
} from "@solana/kit";
import {
  FALCON_VERIFIER,
  VECTOR_PROGRAM,
  buildVectorInitialize,
  falconVectorAddress,
  hexToBytes,
  parseGuardianPub,
} from "@/lib/vector-account";
import { v1Limits, v1Message, walletSupportsV1 } from "@/lib/send";
import { DEMO_GUARDIAN } from "@/lib/drill";
import { DEMO_IDENTITY_HEX } from "@/lib/drill-key";

const PAYER = "BJE5MMbqXjVwjAF7oxwPYXnTXDyspzZyt4vwenNw5ruG" as Address;
const BLOCKHASH = { blockhash: "11111111111111111111111111111111" as Blockhash, lastValidBlockHeight: 0n };

function pub(extra: Record<string, unknown> = {}) {
  return JSON.stringify({
    name: "guardian-1",
    scheme: "falcon512",
    verifier: FALCON_VERIFIER,
    vector_address: DEMO_GUARDIAN,
    public_key_sha256: "00",
    identity_hex: DEMO_IDENTITY_HEX,
    ...extra,
  });
}

describe("C11: đọc file công khai của guardian", () => {
  it("nhận file đúng và tính lại được địa chỉ Vector", () => {
    const g = parseGuardianPub(pub());
    expect(g.name).toBe("guardian-1");
    expect(g.identity.length).toBe(1024);
    expect(g.vectorAddress).toBe(DEMO_GUARDIAN);
    expect(falconVectorAddress(g.identity)).toBe(DEMO_GUARDIAN);
  });

  it("từ chối file có trường giống khoá riêng", () => {
    expect(() => parseGuardianPub(pub({ secret_key: "ab" }))).toThrow(/private key/);
    expect(() => parseGuardianPub(pub({ privateKey: "ab" }))).toThrow(/private key/);
    // G8: tên có thêm đuôi, viết hoa, hoặc nằm trong object con cũng bị từ chối.
    expect(() => parseGuardianPub(pub({ secret_key_hex: "ab" }))).toThrow(/secret_key_hex/);
    expect(() => parseGuardianPub(pub({ FALCON_SECRET: "ab" }))).toThrow(/private key/);
    expect(() => parseGuardianPub(pub({ backup: { seed_phrase: "ab" } }))).toThrow(/backup\.seed_phrase/);
    expect(() => parseGuardianPub(pub({ keys: [{ mnemonic: "ab" }] }))).toThrow(/private key/);
    expect(() => parseGuardianPub(pub({ sk: "ab" }))).toThrow(/private key/);
  });

  it("từ chối địa chỉ không khớp, verifier lạ, scheme lạ, hex hỏng, không phải JSON", () => {
    expect(() => parseGuardianPub(pub({ vector_address: PAYER }))).toThrow(/does not match/);
    expect(() => parseGuardianPub(pub({ verifier: PAYER }))).toThrow(/verifier/);
    expect(() => parseGuardianPub(pub({ scheme: "ed25519" }))).toThrow(/Falcon-512/);
    expect(() => parseGuardianPub(pub({ identity_hex: "zz" }))).toThrow(/hex/);
    expect(() => parseGuardianPub(pub({ identity_hex: "00".repeat(897) }))).toThrow(/1024/);
    expect(() => parseGuardianPub("{nope")).toThrow(/JSON/);
    expect(() => hexToBytes("abc")).toThrow();
  });
});

describe("C11: lệnh Initialize và giao dịch v1", () => {
  const initialize = buildVectorInitialize(hexToBytes(DEMO_IDENTITY_HEX), PAYER);

  it("một lệnh Initialize của Vector 2.0: payer ký, tài khoản Vector, system, verifier", () => {
    expect(initialize).toHaveLength(1);
    const [ix] = initialize;
    expect(ix.programAddress).toBe(VECTOR_PROGRAM);
    expect(ix.accounts?.map((a) => a.address)).toEqual([PAYER, DEMO_GUARDIAN, "11111111111111111111111111111111", FALCON_VERIFIER]);
    expect(ix.data?.[0]).toBe(2); // VectorInstruction.Initialize
    expect(ix.data?.length).toBe(1 + 2 + 1024);
  });

  it("không vừa giao dịch v0 (1.232 byte) nhưng vừa giao dịch v1 (4.096 byte)", () => {
    const signer = createNoopSigner(PAYER);
    const v0 = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayerSigner(signer, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(BLOCKHASH, m),
      (m) => appendTransactionMessageInstructions(initialize, m),
    );
    const v0Size = getTransactionSize(compileTransaction(v0));
    expect(v0Size).toBeGreaterThan(1232);

    const v1 = setTransactionMessageConfig(
      v1Limits({ computeUnitLimit: 40_000, loadedAccountsDataSizeLimit: 150_000 }),
      v1Message(signer, BLOCKHASH, initialize),
    );
    const v1Size = getTransactionSize(compileTransaction(v1));
    expect(v1Size).toBeGreaterThan(1232);
    expect(v1Size).toBeLessThanOrEqual(4096);
    console.info(`[C11] Initialize: v0 ${v0Size} byte, v1 ${v1Size} byte`);
  });

  it("hạn mức v1: CU cộng 10% (tối đa 1,4 triệu), data size làm tròn lên bội 32 KiB", () => {
    expect(v1Limits({ computeUnitLimit: 10_000, loadedAccountsDataSizeLimit: 1 })).toEqual({
      computeUnitLimit: 11_000,
      loadedAccountsDataSizeLimit: 32 * 1024,
    });
    expect(v1Limits({ computeUnitLimit: 1_400_000, loadedAccountsDataSizeLimit: 65_536 })).toEqual({
      computeUnitLimit: 1_400_000,
      loadedAccountsDataSizeLimit: 65_536,
    });
  });

  it("chỉ coi ví hỗ trợ v1 khi feature signAndSendTransaction có 1", () => {
    expect(walletSupportsV1({ supportedTransactionVersions: ["legacy", 0, 1] })).toBe(true);
    expect(walletSupportsV1({ supportedTransactionVersions: ["legacy", 0] })).toBe(false);
    expect(walletSupportsV1({})).toBe(false);
    expect(walletSupportsV1(null)).toBe(false);
  });
});
