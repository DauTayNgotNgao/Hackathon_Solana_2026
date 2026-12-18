import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { findProgram, isStale, loadSnapshot, parseSnapshot, searchProject } from "@/lib/scanner";

const fixture = readFileSync(new URL("./fixtures/program_risk.json", import.meta.url), "utf8");

function ready() {
  const result = parseSnapshot(fixture);
  if (result.status !== "ready") throw new Error(JSON.stringify(result));
  return result.data;
}

describe("program_risk.json", () => {
  it("đọc đủ ba trạng thái assessed, insufficient_data, revoked", () => {
    const data = ready();
    expect(findProgram(data, "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4")).toMatchObject({
      assessment_status: "assessed",
      tier: "Đỏ",
      key: "CvQZZ23qYDWF2RUpxYJ8y9K4skmuvYEEjH7fK58jtipQ",
    });
    expect(findProgram(data, "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8")).toMatchObject({
      assessment_status: "insufficient_data",
      missing_reasons: ["missing_v"],
      tier: null,
    });
    expect(findProgram(data, "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc")?.assessment_status).toBe("revoked");
  });

  it("tra program ID phân biệt hoa thường", () => {
    expect(findProgram(ready(), "jup6lkbzbjs1jkkwapdhny74zcz3tluzoi5qnyvtav4")).toBeNull();
  });

  it("assessed mà thiếu tier thì cả file bị coi là sai schema", () => {
    const broken = JSON.parse(fixture);
    broken.programs.JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4.tier = null;
    expect(parseSnapshot(JSON.stringify(broken))).toEqual({ status: "invalid_snapshot", reason: "invalid_schema" });
    expect(parseSnapshot("{")).toEqual({ status: "invalid_snapshot", reason: "invalid_json" });
  });

  it("tìm theo tên dự án", () => {
    const matches = searchProject(ready(), "raydium");
    expect(matches.map((m) => m.programId)).toEqual(["675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8"]);
    expect(searchProject(ready(), "   ")).toEqual([]);
  });

  it("dữ liệu quá 24 giờ là cũ", () => {
    const data = ready();
    expect(isStale(data, new Date("2026-12-18T23:00:00Z"))).toBe(false);
    expect(isStale(data, new Date("2026-12-19T00:00:01Z"))).toBe(true);
  });

  it("không có file thì trả missing_snapshot", async () => {
    const notFound = (async () => new Response("", { status: 404 })) as typeof fetch;
    expect(await loadSnapshot(notFound)).toEqual({ status: "missing_snapshot" });
    const ok = (async () => new Response(fixture, { status: 200 })) as typeof fetch;
    expect((await loadSnapshot(ok)).status).toBe("ready");
  });
});
