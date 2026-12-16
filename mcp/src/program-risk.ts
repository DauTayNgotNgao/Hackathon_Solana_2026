import bs58 from "bs58";
import { readRiskCsv, type CsvSnapshot, type RiskRecord } from "./risk-csv.js";

type AssessmentStatus =
  | "assessed"
  | "insufficient_data"
  | "not_found"
  | "invalid_input"
  | "missing_snapshot"
  | "invalid_snapshot";

export interface ProgramRisk {
  program_id: string | null;
  authority_type: "upgrade";
  assessment_status: AssessmentStatus;
  snapshot: { source: "csv"; snapshot_id: null; slot: null; timestamp: null } | null;
  records: RiskRecord[];
  evidence: { source: "csv" } | null;
  missing_reasons: string[];
}

function isProgramId(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 32 || value.length > 44) return false;
  try {
    return bs58.decode(value).length === 32;
  } catch {
    return false;
  }
}

function emptyResult(programId: string | null, status: AssessmentStatus): ProgramRisk {
  return {
    program_id: programId,
    authority_type: "upgrade",
    assessment_status: status,
    snapshot: null,
    records: [],
    evidence: null,
    missing_reasons: [status],
  };
}

export function lookupProgramRisk(programId: unknown, snapshot: CsvSnapshot): ProgramRisk {
  if (!isProgramId(programId)) return emptyResult(null, "invalid_input");
  if (snapshot.status !== "ready") return emptyResult(programId, snapshot.status);

  const records = snapshot.records.filter((row) => row.target === programId && row.authority_type === "upgrade");
  const missingReasons = [...new Set(records.flatMap((row) => row.missing_reasons))];
  let status: AssessmentStatus = "assessed";
  if (records.length === 0) {
    status = "not_found";
    missingReasons.push("not_found");
  } else if (missingReasons.length > 0) {
    status = "insufficient_data";
  }

  return {
    program_id: programId,
    authority_type: "upgrade",
    assessment_status: status,
    snapshot: { source: "csv", snapshot_id: null, slot: null, timestamp: null },
    records,
    evidence: { source: "csv" },
    missing_reasons: missingReasons,
  };
}

export async function queryProgramRisk(programId: unknown): Promise<ProgramRisk> {
  if (!isProgramId(programId)) return emptyResult(null, "invalid_input");
  return lookupProgramRisk(programId, await readRiskCsv());
}

export function paginateRiskRecords(records: readonly RiskRecord[], offset: number, limit: number) {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1) {
    throw new RangeError("Pagination requires a nonnegative offset and a positive limit");
  }

  const page = records.slice(offset, offset + limit);
  const next = offset + page.length;
  return { records: page, next_offset: next < records.length ? next : null };
}
