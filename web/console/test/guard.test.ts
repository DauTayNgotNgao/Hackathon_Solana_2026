import { describe, expect, it } from "vitest";
import { generateKeyPairSigner, type Address } from "@solana/kit";
import { AUTHORITY_GUARD_PROGRAM_ADDRESS, findAuthorityPda, findGuardPda } from "@quantum-exposure/authority-guard-client";
import { DAY, buildAdoptProgram, buildInitGuard, fastTrackChoices, nextGuardId, guardWarnings, validateGuardForm, type GuardForm } from "@/lib/guard";
import { testRpc } from "./helpers";

const A = "CvQZZ23qYDWF2RUpxYJ8y9K4skmuvYEEjH7fK58jtipQ";
const B = "GThUX1Atko4tqhN2NaiTazWSeFWMuiUvfFnyJyUghFMJ";
const C = "BJE5MMbqXjVwjAF7oxwPYXnTXDyspzZyt4vwenNw5ruG";
const D = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const FAST = "Emergency votes must be every guardian, or at least 2 and no lower than the threshold.";
const ok = { operator: A, guardians: [B, C], threshold: 2, operatorDelay: 2 * DAY, guardianDelay: 3600 };

describe("kiểm tham số Guard (giống state.rs)", () => {
  it("tham số hợp lệ", () => {
    const r = validateGuardForm(ok);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.params).toMatchObject({ threshold: 2, operatorDelay: 172_800n, guardianDelay: 3_600n, fastTrackThreshold: 0 });
  });

  it.each([
    ["operator là guardian", { guardians: [A, B] }, "The operator can’t also be a guardian."],
    ["guardian trùng", { guardians: [B, B], threshold: 1 }, "The same guardian is listed twice."],
    ["không có guardian", { guardians: [], threshold: 1 }, "Add at least 1 guardian."],
    ["threshold lớn hơn số guardian", { threshold: 3 }, "The threshold must be between 1 and 2."],
    ["time lock operator dưới 1 ngày", { operatorDelay: DAY - 1 }, "The operator time lock must be between 86400 seconds and 30 days."],
    ["time lock operator quá 30 ngày", { operatorDelay: 31 * DAY }, "The operator time lock must be between 86400 seconds and 30 days."],
    ["time lock guardian quá 7 ngày", { guardianDelay: 8 * DAY }, "The guardian time lock must be between 0 and 7 days."],
    ["operator rỗng", { operator: "" }, "The operator must be a valid Solana address."],
    ["6 guardian", { guardians: [B, C, "11111111111111111111111111111112", "SysvarC1ock11111111111111111111111111111111", "SysvarRent111111111111111111111111111111111", "Sysvar1nstructions1111111111111111111111111"] }, "Use at most 5 guardians."],
    ["ngưỡng vá khẩn cấp là 1", { threshold: 1, fastTrackThreshold: 1 }, FAST],
    ["ngưỡng vá khẩn cấp lớn hơn số guardian", { fastTrackThreshold: 3 }, FAST],
    ["ngưỡng vá khẩn cấp thấp hơn threshold", { guardians: [B, C, D], threshold: 3, fastTrackThreshold: 2 }, FAST],
  ])("%s", (_, patch, message) => {
    const r = validateGuardForm({ ...ok, ...patch });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toContain(message);
  });
});

describe("G4: cảnh báo cấu hình yếu", () => {
  const params = (patch: Partial<GuardForm>) => {
    const r = validateGuardForm({ ...ok, ...patch });
    if (!r.ok) throw new Error(r.errors.join("; "));
    return r.params;
  };

  it("2 guardian, threshold 2, time lock guardian 24 giờ: không cảnh báo", () => {
    expect(guardWarnings(params({ guardianDelay: DAY }))).toEqual([]);
  });

  it("threshold 1 và time lock guardian dưới 24 giờ: hai cảnh báo", () => {
    const w = guardWarnings(params({ threshold: 1, guardianDelay: 3_600 }));
    expect(w).toHaveLength(2);
    expect(w[0]).toMatch(/Threshold 1/);
    expect(w[1]).toMatch(/under 24 hours/);
  });

  it("vá khẩn cấp không cần mọi guardian: cảnh báo đánh đổi", () => {
    const three = { guardians: [B, C, D], guardianDelay: DAY };
    expect(guardWarnings(params(three))).toEqual([]);
    expect(guardWarnings(params({ ...three, fastTrackThreshold: 3 }))).toEqual([]);
    const w = guardWarnings(params({ ...three, fastTrackThreshold: 2 }));
    expect(w).toHaveLength(1);
    expect(w[0]).toMatch(/2 of 3 guardians/);
  });

  it("các mức vá khẩn cấp chọn được đều hợp lệ", () => {
    expect(fastTrackChoices(2, 1)).toEqual([]);
    expect(fastTrackChoices(3, 1)).toEqual([2]);
    expect(fastTrackChoices(5, 3)).toEqual([3, 4]);
    expect(fastTrackChoices(1, 1)).toEqual([]);
  });

  it("chỉ 1 guardian", () => {
    expect(guardWarnings(params({ guardians: [B], threshold: 1, guardianDelay: DAY }))[0]).toMatch(/Only 1 guardian/);
  });
});

describe("dựng lệnh bằng client sinh từ IDL", () => {
  it("init_guard: đúng program, PDA và người ký", async () => {
    const creator = await generateKeyPairSigner();
    const r = validateGuardForm(ok);
    if (!r.ok) throw new Error();
    const { guard, authority, instruction } = await buildInitGuard(creator, 3n, r.params);
    expect(instruction.programAddress).toBe(AUTHORITY_GUARD_PROGRAM_ADDRESS);
    expect(instruction.data?.at(-1)).toBe(0); // fast_track_threshold: mọi guardian
    expect(guard).toBe((await findGuardPda({ creator: creator.address, guardId: 3n }))[0]);
    expect(authority).toBe((await findAuthorityPda({ guard }))[0]);
    expect(instruction.accounts?.[0].address).toBe(creator.address);
  });

  it("adopt_program: ví hiện tại là người ký, programdata đúng PDA của loader", async () => {
    const owner = await generateKeyPairSigner();
    const guard = A as Address;
    const ix = await buildAdoptProgram(guard, "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4" as Address, owner);
    const addresses = ix.accounts?.map((a) => a.address);
    expect(addresses).toContain(owner.address);
    expect(addresses).toContain("4Ec7ZxZS6Sbdg5UGSLHbAnM7GQHp2eFd4KYWRexAipQT");
    expect(addresses).toContain("BPFLoaderUpgradeab1e11111111111111111111111");
  });

  it("nextGuardId: lấy id đầu tiên chưa có account, 1 lời gọi RPC", async () => {
    const creator = A as Address;
    const used = (await findGuardPda({ creator, guardId: 0n }))[0];
    const { rpc, calls } = testRpc({ [used]: { owner: AUTHORITY_GUARD_PROGRAM_ADDRESS, data: new Uint8Array(274) } });
    expect(await nextGuardId(rpc, creator)).toBe(1n);
    expect(calls).toHaveLength(1);
  });
});
