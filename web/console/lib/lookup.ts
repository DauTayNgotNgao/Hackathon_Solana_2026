/**
 * Tra cứu một địa chỉ hoặc tên dự án (spec luồng 1, AC1, AC2).
 *
 * - Địa chỉ có trong Scanner và dữ liệu mới (≤ 24 giờ): dùng kết quả Scanner, không gọi RPC.
 * - Không có trong Scanner, hoặc dữ liệu cũ, hoặc không đọc được file: đọc authority trực tiếp từ RPC.
 * - Không phải địa chỉ: tìm theo tên dự án trong Scanner.
 */
import { isAddress } from "@solana/kit";
import { readLiveAuthority, type LiveAuthority } from "./authorities";
import type { CountedRpc } from "./rpc";
import { findProgram, isStale, searchProject, type ProgramRisk, type SnapshotResult } from "./scanner";

export type LiveReason = "not_in_scanner" | "stale_snapshot" | "no_snapshot";

export type LookupResult =
  | {
      kind: "address";
      address: string;
      scanner: ProgramRisk | null;
      live: LiveAuthority | null;
      liveReason: LiveReason | null;
      /** Scanner và chain khác nhau về upgrade authority: hiển thị cảnh báo. */
      authorityChanged: boolean;
    }
  | { kind: "project"; query: string; matches: Array<{ programId: string; record: ProgramRisk }> }
  | { kind: "empty" };

export async function lookup(
  query: string,
  snapshot: SnapshotResult,
  rpc: CountedRpc,
  now: Date = new Date(),
): Promise<LookupResult> {
  const q = query.trim();
  if (!q) return { kind: "empty" };

  if (!isAddress(q)) {
    const matches = snapshot.status === "ready" ? searchProject(snapshot.data, q) : [];
    return { kind: "project", query: q, matches };
  }

  const scanner = snapshot.status === "ready" ? findProgram(snapshot.data, q) : null;
  let liveReason: LiveReason | null = null;
  if (snapshot.status !== "ready") liveReason = "no_snapshot";
  else if (!scanner) liveReason = "not_in_scanner";
  else if (isStale(snapshot.data, now)) liveReason = "stale_snapshot";

  const live = liveReason ? await readLiveAuthority(rpc, q) : null;
  const authorityChanged =
    !!scanner &&
    live?.kind === "program_upgradeable" &&
    (scanner.key ?? null) !== (live.upgradeAuthority ?? null);

  return { kind: "address", address: q, scanner, live, liveReason, authorityChanged };
}
