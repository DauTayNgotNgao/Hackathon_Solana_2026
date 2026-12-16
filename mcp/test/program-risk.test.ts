import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { lookupProgramRisk, paginateRiskRecords, queryProgramRisk } from "../src/program-risk.js";
import { readRiskCsv, resolveRiskCsvPath } from "../src/risk-csv.js";

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const first = "US517G5965aydkZ46HS38QLi7UQiSojurfbQfKCELFx";
const second = "YMN9Qj5jPNp7j14VPcML1B6xGgcPWVZUGLFU3Mnyfaf";
const absent = "cGfHiC6Kgg3FpFZvgwGcswsCRtp4aBP2fzuXRQPizuN";
const key = "gBxS1f6uyyGPuW5MzGBukidSb71jdsCb5fZaoSzULE5";
const pubkey = "k7FaK87WHGVXzkaoHb7CdVPgkKDQhZ29VLDeBVbDfYn";

afterEach(() => vi.unstubAllEnvs());

describe("M1 program risk", () => {
  it("ac1_filters_exact_program_and_upgrade_rows in source order", async () => {
    const snapshot = await readRiskCsv(fixture("data/risk_scores.csv"));
    const result = lookupProgramRisk(first, snapshot);

    expect(result.snapshot).toEqual({ source: "csv", snapshot_id: null, slot: null, timestamp: null });
    expect(result.records.map(({ target, authority_type }) => ({ target, authority_type }))).toEqual([
      { target: first, authority_type: "upgrade" },
      { target: first, authority_type: "upgrade" },
    ]);
    expect(result.records.map((row) => row.evidence.record_number)).toEqual([1, 3]);
    expect(result.records[0].evidence).toMatchObject({
      key,
      pubkey: null,
      project: "Cùng dự án",
      detail: 'Kiểm tra, "tại chỗ"\ndòng tiếp',
    });
    expect(lookupProgramRisk(second, snapshot).records[0].evidence).toMatchObject({
      key,
      project: "Cùng dự án",
    });
    const differentCase = first[0] + first.slice(1).replace(/[a-hj-km-np-z]/, (character) => character.toUpperCase());
    expect(differentCase).not.toBe(first);
    expect(lookupProgramRisk(differentCase, snapshot).assessment_status).toBe("not_found");
  });

  it("ac1_paginates_filtered_records_stably without grouping repeated targets", async () => {
    const snapshot = await readRiskCsv(fixture("data/risk_scores.csv"));
    const result = lookupProgramRisk(first, snapshot);
    const page1 = paginateRiskRecords(result.records, 0, 1);
    const page2 = paginateRiskRecords(result.records, page1.next_offset!, 1);

    expect(page1.next_offset).toBe(1);
    expect(page2.next_offset).toBeNull();
    expect([...page1.records, ...page2.records]).toEqual(result.records);
    expect(paginateRiskRecords(result.records, 50, 1)).toEqual({ records: [], next_offset: null });
    expect(() => paginateRiskRecords(result.records, -1, 1)).toThrow(RangeError);
    expect(() => paginateRiskRecords(result.records, 0, 0)).toThrow(RangeError);
  });

  it("ac2_distinguishes_assessment_and_snapshot_statuses", async () => {
    const snapshot = await readRiskCsv(fixture("data/risk_scores.csv"));
    expect(lookupProgramRisk(second, snapshot)).toMatchObject({
      assessment_status: "assessed",
      records: [{ tier: "Thấp" }],
    });
    expect(lookupProgramRisk(first, snapshot).assessment_status).toBe("insufficient_data");
    expect(lookupProgramRisk(absent, snapshot)).toMatchObject({
      assessment_status: "not_found",
      records: [],
    });
    expect(lookupProgramRisk(first, await readRiskCsv(fixture("absent.csv"))).assessment_status).toBe(
      "missing_snapshot",
    );
    expect(lookupProgramRisk("invalid-id", snapshot).assessment_status).toBe("invalid_input");
    expect(lookupProgramRisk(` ${first}`, snapshot).assessment_status).toBe("invalid_input");
  });

  it.each(["missing-column.csv", "invalid-number.csv", "malformed.csv"])(
    "ac2_rejects_invalid_snapshot %s",
    async (name) => {
      expect(await readRiskCsv(fixture(name))).toEqual({ status: "invalid_snapshot" });
    },
  );

  it("ac3_preserves_zero_and_reports_unconfirmed_fields", async () => {
    const snapshot = await readRiskCsv(fixture("data/risk_scores.csv"));
    const [known, unknown] = lookupProgramRisk(first, snapshot).records;
    expect(known).toMatchObject({
      risk: 0,
      time_lock_seconds: 0,
      key_type: "squads_v4",
      m: 2,
      n: 3,
      pq_status: "unverified",
    });
    expect(unknown).toMatchObject({
      risk: null,
      tier: "Chưa xác định",
      key_type: null,
      m: null,
      n: null,
      time_lock_seconds: null,
      pq_status: "unknown",
      evidence: { project: null, key, pubkey: null },
    });
    expect(unknown.missing_reasons).toEqual(expect.arrayContaining([
      "needs_verification",
      "undetermined_tier",
      "missing_risk",
      "missing_pq_status",
      "missing_key_type",
      "missing_multisig_threshold",
      "missing_time_lock",
    ]));
  });

  it("ac3_maps_legacy_header_by_name_and_keeps_explicit_pubkey", async () => {
    const snapshot = await readRiskCsv(fixture("legacy.csv"));
    const result = lookupProgramRisk(first, snapshot);
    expect(result.records[0]).toMatchObject({
      key_type: "squads_v3",
      m: 2,
      n: 4,
      time_lock_seconds: 0,
      risk: 0,
      pq_status: "unknown",
      evidence: { key, pubkey, project: null },
    });
    expect(result.records[0].missing_reasons).toContain("missing_pq_status");
  });

  it("ac1_bounds_smoke_to_data_records and does not process records beyond the cap", async () => {
    expect(await readRiskCsv(fixture("invalid-number.csv"), 1)).toMatchObject({
      status: "ready",
      records: [{ risk: 0 }],
    });
    await expect(readRiskCsv(fixture("invalid-number.csv"), 0)).rejects.toThrow(RangeError);
  });

  it("ac1_queries_configured_local_dir through the public read-only query", async () => {
    vi.stubEnv("LOCAL_DIR", fixture("."));
    expect(resolveRiskCsvPath()).toBe(fixture("data/risk_scores.csv"));
    expect((await queryProgramRisk(first)).records).toHaveLength(2);
    vi.stubEnv("LOCAL_DIR", "mcp/test/fixtures");
    expect(resolveRiskCsvPath()).toBe(fixture("data/risk_scores.csv"));
    expect((await queryProgramRisk(second)).records).toHaveLength(1);
    vi.stubEnv("LOCAL_DIR", fixture("does-not-exist"));
    expect((await queryProgramRisk("invalid-id")).assessment_status).toBe("invalid_input");
    expect((await queryProgramRisk(first)).assessment_status).toBe("missing_snapshot");
  });
});
