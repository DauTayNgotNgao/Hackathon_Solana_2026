import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { lookup } from "@/lib/lookup";
import { parseSnapshot } from "@/lib/scanner";
import { testRpc, upgradeable } from "./helpers";

const snapshot = parseSnapshot(readFileSync(new URL("./fixtures/program_risk.json", import.meta.url), "utf8"));
const FRESH = new Date("2026-12-18T06:00:00Z");
const LATER = new Date("2026-12-20T06:00:00Z");
const JUP = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const JUP_DATA = "4Ec7ZxZS6Sbdg5UGSLHbAnM7GQHp2eFd4KYWRexAipQT";
const OTHER = "11111111111111111111111111111112";
const KEY_A = "CvQZZ23qYDWF2RUpxYJ8y9K4skmuvYEEjH7fK58jtipQ";
const KEY_B = "GThUX1Atko4tqhN2NaiTazWSeFWMuiUvfFnyJyUghFMJ";

describe("tra cứu (AC1, AC2)", () => {
  it("AC1: program có trong Scanner và dữ liệu mới thì dùng Scanner, không gọi RPC", async () => {
    const { rpc, calls } = testRpc({});
    const result = await lookup(JUP, snapshot, rpc, FRESH);
    expect(result).toMatchObject({ kind: "address", liveReason: null, live: null });
    if (result.kind !== "address") throw new Error();
    expect(result.scanner).toMatchObject({ tier: "Đỏ", key: KEY_A });
    expect(calls).toHaveLength(0);
  });

  it("AC2: program không có trong Scanner thì đọc trực tiếp từ RPC", async () => {
    const { rpc } = testRpc(upgradeable(OTHER, JUP_DATA, KEY_B));
    const result = await lookup(OTHER, snapshot, rpc, FRESH);
    expect(result).toMatchObject({
      kind: "address",
      scanner: null,
      liveReason: "not_in_scanner",
      live: { kind: "program_upgradeable", upgradeAuthority: KEY_B },
    });
  });

  it("dữ liệu Scanner quá 24 giờ thì đọc lại RPC và báo authority đã đổi", async () => {
    const { rpc } = testRpc(upgradeable(JUP, JUP_DATA, KEY_B));
    const result = await lookup(JUP, snapshot, rpc, LATER);
    expect(result).toMatchObject({ liveReason: "stale_snapshot", authorityChanged: true });
  });

  it("không có file Scanner thì vẫn tra được bằng RPC", async () => {
    const { rpc } = testRpc(upgradeable(JUP, JUP_DATA, KEY_A));
    const result = await lookup(JUP, { status: "missing_snapshot" }, rpc, FRESH);
    expect(result).toMatchObject({ scanner: null, liveReason: "no_snapshot", authorityChanged: false });
  });

  it("chuỗi không phải địa chỉ thì tìm theo tên dự án", async () => {
    const { rpc, calls } = testRpc({});
    const result = await lookup("orca", snapshot, rpc, FRESH);
    expect(result).toMatchObject({ kind: "project", matches: [{ programId: "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc" }] });
    expect(calls).toHaveLength(0);
  });
});
