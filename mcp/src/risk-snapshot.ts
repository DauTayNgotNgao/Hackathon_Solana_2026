import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import bs58 from "bs58";
import { z } from "zod";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

export function isProgramId(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 32 || value.length > 44) return false;
  try {
    return bs58.decode(value).length === 32;
  } catch {
    return false;
  }
}

const text = z.string().nullable();
const number = z.number().nullable().default(null);
const count = z.int().nonnegative().nullable().default(null);
const metadata = z.object({
  snapshot_id: text, source: text, slot: z.int().nonnegative().nullable(),
  captured_at: text, tvl_captured_at: text, generated_at: z.string(), git_commit: text,
});
const program = z.object({
  authority_type: z.literal("upgrade"),
  assessment_status: z.enum(["assessed", "insufficient_data", "revoked"]),
  missing_reasons: z.array(z.string().min(1)).optional(),
  key: text,
  structure: text.default(null),
  m: count, n: count, time_lock_seconds: count,
  v: number, k_power: number, k_pq: number, k_active: number,
  risk: number, tier: z.enum(["Đỏ", "Vàng", "Thấp", "Chưa xác định"]).nullable().default(null),
  pq_status: text.default(null),
  evidence: z.object({
    source: z.string(), programdata: text.optional(), programdata_observed: z.boolean(),
    last_upgrade_slot: z.int().nonnegative().nullable().optional(), programdata_fetched_at: text.optional(),
    project: text.optional(), confidence: text.optional(), detail: text.optional(),
    controller_chain: text.optional(), note: text.optional(),
  }),
}).refine((row) => {
  switch (row.assessment_status) {
    case "revoked":
      return row.evidence.programdata_observed && row.key === null && row.k_active === 0;
    case "assessed":
      return row.missing_reasons?.length === 0 && row.risk !== null && row.tier !== null;
    case "insufficient_data":
      return !!row.missing_reasons?.length;
  }
}).transform((row) => ({ ...row, missing_reasons: row.missing_reasons ?? [] }));

const schema = z.object({
  version: z.literal(1),
  snapshot: metadata,
  programs: z.record(z.string().refine(isProgramId), program),
});

type Snapshot = z.infer<typeof schema>;
export type RiskRecord = z.infer<typeof program> & { target: string };
export type RiskSnapshot =
  | { status: "ready"; data: Snapshot; digest: string }
  | { status: "missing_snapshot"; reason: "missing_snapshot" }
  | { status: "invalid_snapshot"; reason: "invalid_json" | "invalid_schema" | "read_error" };

export function parseSnapshot(bytes: Uint8Array): RiskSnapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return { status: "invalid_snapshot", reason: "invalid_json" };
  }
  const result = schema.safeParse(raw);
  return result.success
    ? { status: "ready", data: result.data, digest: createHash("sha256").update(bytes).digest("hex") }
    : { status: "invalid_snapshot", reason: "invalid_schema" };
}

// Scanner publishes by atomic replacement. Check the opened file before reusing a parsed snapshot.
let cached: { identity: string; result: RiskSnapshot } | undefined;

export async function readSnapshot(localDir = process.env.LOCAL_DIR || "local"): Promise<RiskSnapshot> {
  const path = resolve(repoRoot, localDir, "data", "program_risk.json");
  try {
    const file = await open(path, "r");
    try {
      const stat = await file.stat({ bigint: true });
      const identity = [path, stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
      if (cached?.identity === identity) return cached.result;
      const result = parseSnapshot(await file.readFile());
      if (result.status === "ready") cached = { identity, result };
      return result;
    } finally {
      await file.close();
    }
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return { status: "missing_snapshot", reason: "missing_snapshot" };
    }
    return { status: "invalid_snapshot", reason: "read_error" };
  }
}
