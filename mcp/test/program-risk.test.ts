import { readFileSync } from "node:fs";
import { parseSnapshot } from "../src/risk-snapshot.js";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryProgramRisk } from "../src/program-risk.js";

const first = "US517G5965aydkZ46HS38QLi7UQiSojurfbQfKCELFx";
const second = "YMN9Qj5jPNp7j14VPcML1B6xGgcPWVZUGLFU3Mnyfaf";

beforeEach(() => { vi.stubEnv("LOCAL_DIR", "mcp/test/fixtures"); });
afterEach(() => vi.unstubAllEnvs());

describe("M1 program risk", () => {
  it("ac1 reads the exact ID from relative and absolute LOCAL_DIR", async () => {
    const result = await queryProgramRisk(first);
    expect(result).toMatchObject({
      snapshot: { source: "fixture", snapshot_id: "offline-v1" },
      records: [{ target: first, authority_type: "upgrade", evidence: { source: "fixture" } }],
    });
    vi.stubEnv("LOCAL_DIR", fileURLToPath(new URL("./fixtures/", import.meta.url)));
    expect(await queryProgramRisk(first)).toEqual(result);
    expect(await queryProgramRisk(first.replace("a", "A"))).toMatchObject({
      assessment_status: "not_found", records: [], snapshot: result.snapshot,
    });
  });

  it("ac2 validates input before opening the snapshot", async () => {
    vi.stubEnv("LOCAL_DIR", "mcp/test/fixtures/missing");
    for (const value of ["invalid-id", " " + first, "1".repeat(33), null, 1]) {
      expect(await queryProgramRisk(value)).toMatchObject({ assessment_status: "invalid_input", program_id: null });
    }
    expect(await queryProgramRisk(first)).toMatchObject({ assessment_status: "missing_snapshot" });
  });

  it("ac3 preserves zero, threshold, time lock and explicit PQ", async () => {
    expect(await queryProgramRisk(second)).toMatchObject({
      assessment_status: "assessed", missing_reasons: [],
      records: [{ risk: 0, tier: "Thấp", m: 2, n: 3, time_lock_seconds: 0, pq_status: "unverified" }],
    });
  });
});

describe("AC2–AC4 Scanner JSON v1", () => {
  const fixture = readFileSync(new URL("./fixtures/data/program_risk.json", import.meta.url), "utf8");
  function parseRow(changes: Record<string, unknown>) {
    const data = JSON.parse(fixture);
    Object.assign(data.programs[first], changes);
    return parseSnapshot(Buffer.from(JSON.stringify(data)));
  }

  it.each([
    { authority_type: "mint" },
    { assessment_status: "unknown" },
    { missing_reasons: "missing_value" },
    { risk: "0" },
    { risk: null },
    { tier: "invalid" },
    { assessment_status: "revoked" },
    { assessment_status: "insufficient_data", missing_reasons: [] },
  ])("rejects an invalid upgrade assessment %j", (changes) => {
    expect(parseRow(changes)).toEqual({ status: "invalid_snapshot", reason: "invalid_schema" });
  });

  it("keeps a known score with incomplete controller evidence", () => {
    const row = {
      assessment_status: "insufficient_data", risk: 5_000_000, tier: "Chưa xác định",
      missing_reasons: ["missing_controller_programdata", "needs_verification"],
    };
    expect(parseRow(row)).toMatchObject({ status: "ready", data: { programs: { [first]: row } } });
  });

  it("rejects invalid UTF-8 and invalid program maps", () => {
    expect(parseSnapshot(Buffer.from([255]))).toMatchObject({ reason: "invalid_json" });
    for (const programs of [[], null, { invalid: JSON.parse(fixture).programs[first] }]) {
      const input = { ...JSON.parse(fixture), programs };
      expect(parseSnapshot(Buffer.from(JSON.stringify(input)))).toMatchObject({ reason: "invalid_schema" });
    }
  });
});

it("ac8 binds the exact snapshot bytes without exposing a digest through stdio", async () => {
  const bytes = readFileSync(new URL("./fixtures/data/program_risk.json", import.meta.url));
  const original = parseSnapshot(bytes);
  const changed = parseSnapshot(Buffer.concat([bytes, Buffer.from("\n")]));
  expect(original).toMatchObject({ status: "ready", digest: expect.stringMatching(/^[a-f0-9]{64}$/) });
  expect(changed).not.toEqual(original);
  expect(await queryProgramRisk(first)).not.toHaveProperty("digest");
});
