import { describe, expect, it } from "vitest";
import { decodeMint, readLiveAuthority, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "@/lib/authorities";
import { TokenAuthority } from "@/lib/guard";
import { addressBytes, mint, testRpc, upgradeable } from "./helpers";

const PROGRAM = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const PROGRAMDATA = "4Ec7ZxZS6Sbdg5UGSLHbAnM7GQHp2eFd4KYWRexAipQT";
const KEY_A = "CvQZZ23qYDWF2RUpxYJ8y9K4skmuvYEEjH7fK58jtipQ";
const KEY_B = "GThUX1Atko4tqhN2NaiTazWSeFWMuiUvfFnyJyUghFMJ";
const MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

describe("đọc authority trực tiếp (AC2)", () => {
  it("program upgradeable: 2 lời gọi, lần hai chỉ lấy 41 byte ProgramData", async () => {
    const { rpc, calls, meter } = testRpc(upgradeable(PROGRAM, PROGRAMDATA, KEY_A, 777n));
    const live = await readLiveAuthority(rpc, PROGRAM);
    expect(live).toEqual({
      kind: "program_upgradeable",
      address: PROGRAM,
      programdata: PROGRAMDATA,
      upgradeAuthority: KEY_A,
      lastDeploySlot: 777n,
    });
    expect(calls).toHaveLength(2);
    expect((calls[1].params as [unknown, { dataSlice: unknown }])[1].dataSlice).toEqual({ offset: 4, length: 41 });
    expect(meter.usage().used).toBe(2);
  });

  it("program đã khoá vĩnh viễn: authority null", async () => {
    const { rpc } = testRpc(upgradeable(PROGRAM, PROGRAMDATA, null));
    const live = await readLiveAuthority(rpc, PROGRAM);
    expect(live).toMatchObject({ kind: "program_upgradeable", upgradeAuthority: null });
  });

  it("không có account", async () => {
    const { rpc } = testRpc({});
    expect(await readLiveAuthority(rpc, PROGRAM)).toEqual({ kind: "not_found", address: PROGRAM });
  });

  it("mint SPL Token: mint và freeze authority", async () => {
    const { rpc } = testRpc({ [MINT]: { owner: TOKEN_PROGRAM, data: mint({ mintAuthority: KEY_A, freeze: KEY_B }) } });
    expect(await readLiveAuthority(rpc, MINT)).toMatchObject({
      kind: "mint",
      tokenProgram: TOKEN_PROGRAM,
      mintAuthority: KEY_A,
      freezeAuthority: KEY_B,
      permanentDelegate: null,
      decimals: 6,
    });
  });

  it("mint Token-2022 có PermanentDelegate", async () => {
    const data = mint({ mintAuthority: null, freeze: null, delegate: KEY_B, token2022: true });
    const { rpc } = testRpc({ [MINT]: { owner: TOKEN_2022_PROGRAM, data } });
    expect(await readLiveAuthority(rpc, MINT)).toMatchObject({
      kind: "mint",
      mintAuthority: null,
      freezeAuthority: null,
      permanentDelegate: KEY_B,
    });
  });

  it("mint Token-2022: liệt kê các quyền Guard không giữ được (G7)", () => {
    const fee = new Uint8Array(108);
    fee.set(addressBytes(KEY_A), 0); // đổi phí
    // rút phí: để trống (toàn số 0)
    const close = addressBytes(KEY_B);
    const pause = new Uint8Array(33);
    pause.set(addressBytes(KEY_A), 0);
    const data = mint({
      mintAuthority: KEY_A,
      freeze: null,
      token2022: true,
      extensions: [
        { type: 1, data: fee },
        { type: 3, data: close },
        { type: 26, data: pause },
      ],
    });
    const decoded = decodeMint(data)!;
    expect(decoded.permanentDelegate).toBeNull();
    expect(decoded.otherAuthorities.map((a) => [a.extension, a.holder, a.authority])).toEqual([
      ["TransferFeeConfig", KEY_A, TokenAuthority.TransferFeeConfig],
      ["MintCloseAuthority", KEY_B, TokenAuthority.CloseMint],
      ["PausableConfig", KEY_A, TokenAuthority.Pause],
    ]);
  });

  it("TLV hỏng (độ dài vượt account) thì dừng đọc, không lỗi", () => {
    const data = mint({ mintAuthority: KEY_A, freeze: null, token2022: true, extensions: [{ type: 3, data: addressBytes(KEY_B) }] });
    new DataView(data.buffer).setUint16(168, 500, true);
    expect(decodeMint(data)!.otherAuthorities).toEqual([]);
  });

  it("mint chưa khởi tạo thì không giải mã", () => {
    const data = mint({ mintAuthority: KEY_A, freeze: null });
    data[45] = 0;
    expect(decodeMint(data)).toBeNull();
  });

  it("chuỗi không phải địa chỉ thì báo lỗi, không gọi RPC", async () => {
    const { rpc, calls } = testRpc({});
    await expect(readLiveAuthority(rpc, "khong-phai-dia-chi")).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });
});
