/**
 * Đọc `program_risk.json` phiên bản 1 của Scanner (docs/data-contract.md, bước 5 của dev/scanner).
 * Schema giữ giống `mcp/src/risk-snapshot.ts` để Console và MCP trả lời giống nhau.
 */
import { isAddress } from "@solana/kit";
import { z } from "zod";

export const SNAPSHOT_URL = "/data/program_risk.json";
export const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

const text = z.string().nullable();
const number = z.number().nullable().default(null);
const count = z.int().nonnegative().nullable().default(null);

const metadata = z.object({
  snapshot_id: text,
  source: text,
  slot: z.int().nonnegative().nullable(),
  captured_at: text,
  tvl_captured_at: text,
  generated_at: z.string(),
  git_commit: text,
});

const program = z
  .object({
    authority_type: z.literal("upgrade"),
    assessment_status: z.enum(["assessed", "insufficient_data", "revoked"]),
    missing_reasons: z.array(z.string().min(1)).optional(),
    key: text,
    structure: text.default(null),
    m: count,
    n: count,
    time_lock_seconds: count,
    v: number,
    k_power: number,
    k_pq: number,
    k_active: number,
    risk: number,
    tier: z.enum(["Đỏ", "Vàng", "Thấp", "Chưa xác định"]).nullable().default(null),
    pq_status: text.default(null),
    evidence: z.object({
      source: z.string(),
      programdata: text.optional(),
      programdata_observed: z.boolean(),
      last_upgrade_slot: z.int().nonnegative().nullable().optional(),
      programdata_fetched_at: text.optional(),
      project: text.optional(),
      confidence: text.optional(),
      detail: text.optional(),
      controller_chain: text.optional(),
      note: text.optional(),
    }),
  })
  .refine((row) => {
    switch (row.assessment_status) {
      case "revoked":
        return row.evidence.programdata_observed && row.key === null && row.k_active === 0;
      case "assessed":
        return row.missing_reasons?.length === 0 && row.risk !== null && row.tier !== null;
      case "insufficient_data":
        return !!row.missing_reasons?.length;
    }
  })
  .transform((row) => ({ ...row, missing_reasons: row.missing_reasons ?? [] }));

const schema = z.object({
  version: z.literal(1),
  snapshot: metadata,
  programs: z.record(z.string().refine((id) => isAddress(id)), program),
});

export type Snapshot = z.infer<typeof schema>;
export type ProgramRisk = z.infer<typeof program>;

export type SnapshotResult =
  | { status: "ready"; data: Snapshot }
  | { status: "missing_snapshot" }
  | { status: "invalid_snapshot"; reason: "invalid_json" | "invalid_schema" | "read_error" };

export function parseSnapshot(json: string): SnapshotResult {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return { status: "invalid_snapshot", reason: "invalid_json" };
  }
  const result = schema.safeParse(raw);
  return result.success ? { status: "ready", data: result.data } : { status: "invalid_snapshot", reason: "invalid_schema" };
}

export async function loadSnapshot(fetchImpl: typeof fetch = fetch, url = SNAPSHOT_URL): Promise<SnapshotResult> {
  try {
    const response = await fetchImpl(url, { cache: "no-store" });
    if (response.status === 404) return { status: "missing_snapshot" };
    if (!response.ok) return { status: "invalid_snapshot", reason: "read_error" };
    return parseSnapshot(await response.text());
  } catch {
    return { status: "invalid_snapshot", reason: "read_error" };
  }
}

/** Thời điểm chụp dữ liệu: `captured_at`, không có thì `generated_at`. */
export function capturedAt(snapshot: Snapshot): Date | null {
  const value = snapshot.snapshot.captured_at ?? snapshot.snapshot.generated_at;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Quá 24 giờ (hoặc không rõ thời điểm) thì phải đọc lại authority từ RPC (spec luồng 1). */
export function isStale(snapshot: Snapshot, now: Date): boolean {
  const at = capturedAt(snapshot);
  return at === null || now.getTime() - at.getTime() > STALE_AFTER_MS;
}

/** Tra đúng program ID (phân biệt hoa thường, như CLI của Scanner). */
export function findProgram(snapshot: Snapshot, programId: string): ProgramRisk | null {
  const programs = snapshot.programs as Record<string, ProgramRisk>;
  return Object.hasOwn(programs, programId) ? programs[programId] : null;
}

/** Tìm theo tên dự án trong `evidence.project`, không phân biệt hoa thường; tối đa `limit` kết quả. */
export function searchProject(
  snapshot: Snapshot,
  query: string,
  limit = 20,
): Array<{ programId: string; record: ProgramRisk }> {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const matches: Array<{ programId: string; record: ProgramRisk }> = [];
  for (const [programId, record] of Object.entries(snapshot.programs)) {
    if (record.evidence.project?.toLowerCase().includes(needle)) {
      matches.push({ programId, record });
      if (matches.length >= limit) break;
    }
  }
  return matches;
}
