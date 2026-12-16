import { createReadStream } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "csv-parse";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const requiredColumns = ["target", "authority_type", "tier", "risk"];
const tiers = ["Đỏ", "Vàng", "Thấp", "Chưa xác định"] as const;
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

export interface RiskRecord {
  target: string;
  authority_type: string;
  tier: (typeof tiers)[number] | null;
  risk: number | null;
  key_type: string | null;
  m: number | null;
  n: number | null;
  time_lock_seconds: number | null;
  pq_status: string;
  evidence: {
    source: string | null;
    record_number: number;
    project: string | null;
    key: string | null;
    pubkey: string | null;
    detail: string | null;
    controller_chain: string | null;
    note: string | null;
  };
  missing_reasons: string[];
}

export type CsvSnapshot =
  | { status: "ready"; records: readonly RiskRecord[] }
  | { status: "missing_snapshot" | "invalid_snapshot" };

export function resolveRiskCsvPath(): string {
  return resolve(repoRoot, process.env.LOCAL_DIR || "local", "data", "risk_scores.csv");
}

function readHeader(fields: string[]): Map<string, number> {
  const header = new Map(fields.map((field, index) => [field.trim(), index]));
  if (header.size !== fields.length || header.has("") || requiredColumns.some((column) => !header.has(column))) {
    throw new Error("Invalid risk CSV header");
  }
  return header;
}

function numberFrom(value: string | null, column: string): number | null {
  if (value === null) return null;
  const text = value.trim();
  const number = Number(text);
  if (!decimal.test(text) || !Number.isFinite(number)) {
    throw new Error(`Invalid numeric field ${column}`);
  }
  return number;
}

function readRecord(fields: string[], header: Map<string, number>, recordNumber: number): RiskRecord {
  if (fields.length !== header.size) throw new Error("Invalid risk CSV record width");

  const get = (column: string): string | null => {
    const index = header.get(column);
    const field = index === undefined ? undefined : fields[index];
    return field?.trim() ? field : null;
  };

  const target = get("target");
  const authorityType = get("authority_type");
  const rawTier = get("tier")?.trim() ?? null;
  const tier = tiers.find((candidate) => candidate === rawTier) ?? null;
  if (target === null || authorityType === null || (rawTier !== null && tier === null)) {
    throw new Error("Invalid risk CSV target, authority type, or tier");
  }

  const risk = numberFrom(get("risk"), "risk");
  const value = numberFrom(get("v"), "v");
  const keyType = get("key_type")?.trim() ?? null;
  const m = numberFrom(get("m") ?? get("threshold"), "m");
  const n = numberFrom(get("n") ?? get("n_members"), "n");
  const timeLock = numberFrom(get("time_lock_seconds") ?? get("time_lock_s"), "time_lock_seconds");
  const pqStatus = get("pq_status")?.trim() ?? "unknown";

  const reasons = new Set(
    (get("missing_reasons") ?? "").split(";").map((reason) => reason.trim()).filter(Boolean),
  );
  if (tier === null) reasons.add("missing_tier");
  if (tier === "Chưa xác định") reasons.add("undetermined_tier");
  if (risk === null) reasons.add("missing_risk");
  if (header.has("v") && value === null) reasons.add("missing_value");
  if (keyType === null) reasons.add("missing_key_type");
  if (m === null || n === null) reasons.add("missing_multisig_threshold");
  if (timeLock === null) reasons.add("missing_time_lock");
  if (pqStatus === "unknown") reasons.add("missing_pq_status");
  if (["true", "1"].includes((get("has_missing") ?? "").trim().toLowerCase()) && reasons.size === 0) {
    reasons.add("scanner_incomplete_assessment");
  }

  return {
    target,
    authority_type: authorityType,
    tier,
    risk,
    key_type: keyType,
    m,
    n,
    time_lock_seconds: timeLock,
    pq_status: pqStatus,
    evidence: {
      source: get("source"),
      record_number: recordNumber,
      project: get("project"),
      key: get("key"),
      pubkey: get("pubkey"),
      detail: get("detail"),
      controller_chain: get("chain"),
      note: get("note"),
    },
    missing_reasons: [...reasons],
  };
}

export async function readRiskCsv(path = resolveRiskCsvPath(), maxRecords?: number): Promise<CsvSnapshot> {
  if (maxRecords !== undefined && (!Number.isSafeInteger(maxRecords) || maxRecords < 1)) {
    throw new RangeError("maxRecords must be a positive safe integer");
  }

  const parser = parse({
    bom: true,
    skip_empty_lines: true,
    relax_column_count: true,
    to: maxRecords === undefined ? undefined : maxRecords + 1,
  });
  const input = createReadStream(path, { highWaterMark: 4096 });
  input.once("error", (error) => parser.destroy(error));
  input.pipe(parser);

  try {
    let header: Map<string, number> | undefined;
    const records: RiskRecord[] = [];
    for await (const fields of parser as AsyncIterable<string[]>) {
      if (fields.length === 1 && !fields[0].trim()) continue;
      if (!header) {
        header = readHeader(fields);
      } else {
        records.push(readRecord(fields, header, records.length + 1));
      }
    }

    return header ? { status: "ready", records } : { status: "invalid_snapshot" };
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return { status: "missing_snapshot" };
    }
    return { status: "invalid_snapshot" };
  } finally {
    input.destroy();
  }
}
