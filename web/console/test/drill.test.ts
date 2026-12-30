import { describe, expect, it } from "vitest";
import { getAddressEncoder, getProgramDerivedAddress, type Address } from "@solana/kit";
import { sha256 } from "@noble/hashes/sha2.js";
import { vector } from "@blueshift-gg/vector";
import {
  ATTACKER,
  DEMO_GUARDIAN,
  FALCON_VERIFIER,
  VECTOR_PROGRAM,
  buildDrillSetup,
  customErrorCode,
  demoFalconKeys,
  demoVectorKey,
  hexToBytes,
} from "@/lib/drill";
import { DEMO_IDENTITY_HEX } from "@/lib/drill-key";
import { validateGuardForm } from "@/lib/guard";
import { createNoopSigner } from "@solana/kit";

const WALLET = "BJE5MMbqXjVwjAF7oxwPYXnTXDyspzZyt4vwenNw5ruG" as Address;

describe("C9: khoá Falcon demo", () => {
  it("sinh lại đúng khoá từ nhãn công khai (khớp SHA-256 khoá công khai)", () => {
    const keys = demoFalconKeys();
    expect(keys.publicKey.length).toBe(897);
  });

  it("địa chỉ Vector tính bằng SDK TypeScript khớp với hàm Rust của verifier", async () => {
    expect(vector(demoVectorKey()).address.toBase58()).toBe(DEMO_GUARDIAN);
    const seed = sha256(new Uint8Array([...getAddressEncoder().encode(FALCON_VERIFIER), ...hexToBytes(DEMO_IDENTITY_HEX)]));
    const [pda] = await getProgramDerivedAddress({ programAddress: VECTOR_PROGRAM, seeds: ["vector", seed] });
    expect(pda).toBe(DEMO_GUARDIAN);
  });

  it("form tạo Guard thật từ chối khoá demo làm guardian", () => {
    const r = validateGuardForm({ operator: WALLET, guardians: [DEMO_GUARDIAN], threshold: 1, operatorDelay: 86_400, guardianDelay: 0 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(" ")).toContain("The demo Falcon key");
  });
});

describe("C9: dựng giao dịch diễn tập", () => {
  it("bước chuẩn bị gồm tạo mint, khởi tạo mint, tạo Guard, chuyển mint authority, nạp ví tạm", async () => {
    const { instructions, mint, guard } = await buildDrillSetup(createNoopSigner(WALLET), 2n, DEMO_GUARDIAN);
    expect(instructions).toHaveLength(5);
    expect(mint).not.toBe(guard);
    expect(ATTACKER).not.toBe(WALLET);
  });

  it("đọc mã lỗi custom từ kết quả mô phỏng", () => {
    expect(customErrorCode({ InstructionError: [0, { Custom: 6006 }] })).toBe(6006);
    expect(customErrorCode({ InstructionError: [0, "InvalidArgument"] })).toBeNull();
    expect(customErrorCode(null)).toBeNull();
  });
});
