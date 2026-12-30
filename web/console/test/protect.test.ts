import { describe, expect, it } from "vitest";
import type { Address } from "@solana/kit";
import type { LiveAuthority } from "@/lib/authorities";
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "@/lib/authorities";
import { TokenAuthority } from "@/lib/guard";
import { beforeAfter, checkEligibility, confirmationCode, isConfirmed, mintGaps, verifyProtected } from "@/lib/protect";
import { mint, testRpc, upgradeable } from "./helpers";

const PROGRAM = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4" as Address;
const PROGRAMDATA = "4Ec7ZxZS6Sbdg5UGSLHbAnM7GQHp2eFd4KYWRexAipQT" as Address;
const WALLET = "CvQZZ23qYDWF2RUpxYJ8y9K4skmuvYEEjH7fK58jtipQ" as Address;
const OTHER = "GThUX1Atko4tqhN2NaiTazWSeFWMuiUvfFnyJyUghFMJ" as Address;
const PDA = "BJE5MMbqXjVwjAF7oxwPYXnTXDyspzZyt4vwenNw5ruG" as Address;
const MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" as Address;

const program = (authority: Address | null): LiveAuthority => ({
  kind: "program_upgradeable",
  address: PROGRAM,
  programdata: PROGRAMDATA,
  upgradeAuthority: authority,
  lastDeploySlot: 1n,
});

const mintLive = (mintAuthority: Address | null, freeze: Address | null, delegate: Address | null = null): LiveAuthority => ({
  kind: "mint",
  address: MINT,
  tokenProgram: delegate ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM,
  mintAuthority,
  freezeAuthority: freeze,
  permanentDelegate: delegate,
  otherAuthorities: [],
  supply: 0n,
  decimals: 6,
});

describe("AC3: chỉ authority hiện tại mới chuyển quyền được", () => {
  it("ví đúng là upgrade authority", () => {
    expect(checkEligibility(program(WALLET), WALLET)).toMatchObject({ ok: true, target: { kind: "program", address: PROGRAM } });
  });
  it("ví khác thì bị chặn và nói rõ ai đang giữ", () => {
    const r = checkEligibility(program(OTHER), WALLET);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain(OTHER);
  });
  it("chưa kết nối ví", () => {
    expect(checkEligibility(program(WALLET), null)).toEqual({ ok: false, reason: "No wallet is connected." });
  });
  it("program đã khoá vĩnh viễn", () => {
    expect(checkEligibility(program(null), WALLET).ok).toBe(false);
  });
  it("mint: kiểm đúng loại quyền được chọn", () => {
    const live = mintLive(OTHER, WALLET);
    expect(checkEligibility(live, WALLET, TokenAuthority.MintTokens).ok).toBe(false);
    expect(checkEligibility(live, WALLET, TokenAuthority.FreezeAccount)).toMatchObject({
      ok: true,
      target: { kind: "mint", tokenProgram: TOKEN_PROGRAM, authorityType: TokenAuthority.FreezeAccount },
    });
    expect(checkEligibility(mintLive(null, null, WALLET), WALLET, TokenAuthority.PermanentDelegate).ok).toBe(true);
  });
  it("địa chỉ không phải program hay mint", () => {
    expect(checkEligibility({ kind: "not_found", address: MINT }, WALLET).ok).toBe(false);
  });
});

describe("AC4: xác nhận 4 ký tự cuối", () => {
  it("đúng thì cho qua, sai hoặc sai hoa thường thì chặn", () => {
    expect(confirmationCode(PROGRAM)).toBe("TaV4");
    expect(isConfirmed("TaV4", PROGRAM)).toBe(true);
    expect(isConfirmed(" TaV4 ", PROGRAM)).toBe(true);
    expect(isConfirmed("tav4", PROGRAM)).toBe(false);
    expect(isConfirmed("TaV", PROGRAM)).toBe(false);
    expect(isConfirmed("", PROGRAM)).toBe(false);
  });
});

describe("bảng trước/sau", () => {
  it("ghi rõ authority cũ và Authority PDA mới", () => {
    const rows = beforeAfter({ kind: "program", address: PROGRAM }, WALLET, OTHER, PDA);
    expect(rows[0]).toMatchObject({ field: "Upgrade authority" });
    expect(rows[0].before).toContain(WALLET);
    expect(rows[0].after).toContain(PDA);
  });
});

describe("AC5: đọc lại chain sau khi gửi", () => {
  it("authority bằng Authority PDA thì là đã bảo vệ", async () => {
    const { rpc } = testRpc(upgradeable(PROGRAM, PROGRAMDATA, PDA));
    expect(await verifyProtected(rpc, { kind: "program", address: PROGRAM }, PDA)).toMatchObject({ status: "protected" });
  });
  it("authority vẫn là ví cũ thì báo chưa bảo vệ", async () => {
    const { rpc } = testRpc(upgradeable(PROGRAM, PROGRAMDATA, WALLET));
    expect(await verifyProtected(rpc, { kind: "program", address: PROGRAM }, PDA)).toMatchObject({
      status: "not_protected",
      holder: WALLET,
    });
  });
  it("mint: đọc đúng loại quyền", async () => {
    const { rpc } = testRpc({ [MINT]: { owner: TOKEN_PROGRAM, data: mint({ mintAuthority: WALLET, freeze: PDA }) } });
    const target = { kind: "mint", address: MINT, tokenProgram: TOKEN_PROGRAM, authorityType: TokenAuthority.FreezeAccount } as const;
    expect((await verifyProtected(rpc, target, PDA)).status).toBe("protected");
  });
});

describe("G7: quyền của mint còn nằm ngoài Guard", () => {
  it("báo quyền mint khác chưa chuyển và quyền extension Guard không giữ được", () => {
    const live = {
      ...(mintLive(WALLET, OTHER, PDA) as Extract<LiveAuthority, { kind: "mint" }>),
      otherAuthorities: [
        { extension: "MintCloseAuthority", label: "close the mint", holder: WALLET, authority: TokenAuthority.CloseMint },
        { extension: "PausableConfig", label: "pause all transfers", holder: PDA, authority: TokenAuthority.Pause },
        { extension: "TokenMetadata", label: "change the name", holder: OTHER, authority: TokenAuthority.TokenMetadata },
      ],
    };
    const gaps = mintGaps(live, TokenAuthority.MintTokens, PDA);
    expect(gaps).toHaveLength(3);
    expect(gaps[0]).toContain(`freeze authority is still held by ${OTHER}`);
    // Nhắc chuyển nốt từng quyền còn ở ngoài.
    expect(gaps[1]).toMatch(/close authority .* Protect it with another transfer/);
    expect(gaps[2]).toMatch(/metadata update authority .* Protect it with another transfer/);
    // permanent delegate và pause đã ở PDA: không báo.
    expect(gaps.join(" ")).not.toContain("pause");
    // Đang chuyển chính quyền đóng mint thì không nhắc lại quyền đó.
    expect(mintGaps(live, TokenAuthority.CloseMint, PDA).join(" ")).not.toContain("close authority");
  });

  it("chuyển được quyền đóng mint của Token-2022 (đọc từ extension)", () => {
    const live = {
      ...(mintLive(null, null, OTHER) as Extract<LiveAuthority, { kind: "mint" }>),
      otherAuthorities: [{ extension: "MintCloseAuthority", label: "close the mint", holder: WALLET, authority: TokenAuthority.CloseMint }],
    };
    expect(checkEligibility(live, WALLET, TokenAuthority.CloseMint)).toMatchObject({
      ok: true, target: { kind: "mint", authorityType: TokenAuthority.CloseMint },
    });
    expect(checkEligibility(live, WALLET, TokenAuthority.Pause)).toEqual({ ok: false, reason: "This mint has no pause authority: there is nothing to protect." });
  });

  it("program thì không có gì để báo", () => {
    expect(mintGaps(program(WALLET), TokenAuthority.MintTokens, PDA)).toEqual([]);
  });
});
