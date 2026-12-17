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
