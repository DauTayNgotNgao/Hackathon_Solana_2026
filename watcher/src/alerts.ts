import type { Address } from "@solana/kit";
import type { HashEvidence } from "./expectations.js";
import type { Proposal } from "./guard-fixture.js";
import type { Intent } from "./store.js";

export type Level = "Thông tin" | "Cảnh báo" | "Khẩn cấp";
export type Contact = Pick<Intent, "channel" | "destination">;
export interface Routes {
  primary: Contact;
  additional: Contact[];
  identities?: { channel: Intent["channel"]; userId: string }[];
}
export interface AlertConfig {
  name: string;
  console_url?: string;
  explorer_url?: string;
}

const titles: Record<string, string> = {
  E1: "Đề xuất của operator", E2: "Đề xuất của guardian", E3: "Thêm phiếu duyệt",
  E4: "Đã hủy đề xuất", E5: "Đã thực thi", E6: "Đã thực thi đường nhanh",
  E7: "Bật lockdown", E8: "Thoát lockdown", E9: "Đổi cấu hình",
  E10: "Sắp đến ETA, chưa xác nhận", E11: "Thay đổi authority",
  E12: "Thay đổi slot nâng cấp", E13: "Mất kết nối RPC", E14: "Program phụ thuộc thay đổi",
};

function etaText(eta: bigint) {
  if (eta < -8640000000000n || eta > 8640000000000n) return `${eta} giây Unix (ngoài phạm vi lịch)`;
  const date = new Date(Number(eta) * 1000);
  const local = new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh", dateStyle: "short", timeStyle: "medium", hourCycle: "h23",
  }).format(date);
  return `${local} (Việt Nam) / ${date.toISOString().slice(0, 19).replace("T", " ")} UTC`;
}

function link(template: string | undefined, guard: string, index: string) {
  if (!template?.includes("{guard}")) return;
  try {
    const url = new URL(template.replaceAll("{guard}", guard).replaceAll("{index}", index));
    if (url.protocol !== "https:" || url.username || url.password || url.hash) return;
    // Navigation parameters only. Never forward arbitrary config or callback data.
    for (const [key, value] of url.searchParams) {
      if (url.searchParams.getAll(key).length !== 1) return;
      if (key === "cluster" || key === "network") {
        if (!["devnet", "testnet", "mainnet-beta"].includes(value)) return;
      } else if (key === "guard" && value === guard) continue;
      else if ((key === "proposal" || key === "index") && index && value === index) continue;
      else if (key !== "action" || value !== "lockdown") return;
    }
    return url.href;
  } catch {
    return;
  }
}

export function formatAlert(
  guard: string, event: string, level: Level, reminder: string,
  config?: AlertConfig, proposal?: Proposal, hash?: HashEvidence, detail?: string, note?: string,
) {
  const index = proposal?.index.toString() ?? "";
  const explorer = link(config?.explorer_url, guard, index) ?? `https://explorer.solana.com/address/${guard}?cluster=devnet`;
  const consoleUrl = link(config?.console_url, guard, index);
  const action = proposal ? proposal.action.name + " " + JSON.stringify(proposal.action.params,
    (_, value) => typeof value === "bigint" ? String(value) : value) : detail ?? "Không áp dụng";
  let status = "Không áp dụng";
  if (proposal?.action.name === "UpgradeProgram") {
    status = "Không có dữ liệu để so";
    if (hash && hash.buffer === proposal.action.params.buffer && hash.expectedSha256 &&
        /^[a-f0-9]{64}$/.test(hash.sha256) && /^[a-f0-9]{64}$/.test(hash.expectedSha256)) {
      status = hash.sha256 === hash.expectedSha256 ? "Khớp" : "Không khớp";
    }
  }
  return [
    `[${level}] ${event} ${titles[event] ?? ""} · ${config?.name ?? "Guard demo"}`,
    `Guard ${guard}`,
    `Người đề xuất: ${proposal?.proposer ?? "Không áp dụng"}`,
    `Hành động: ${action}`,
    `ETA: ${proposal ? etaText(proposal.eta) : "Không áp dụng"}`,
    `Hash: ${status}`,
    note ?? "",
    `Explorer: ${explorer}`,
    consoleUrl ? `Console: ${consoleUrl}` : `Console (demo): https://console.invalid/guard/${guard}?action=lockdown`,
    proposal ? `Đề xuất #${index}` : "",
    proposal?.status === 0 ? `Đã xem: /ack ${index} ${guard}` : "",
    reminder === "initial" ? "" : `Mốc: ${reminder}`,
  ].filter(Boolean).join("\n");
}

export interface Schedule {
  unusual?: boolean;
  elapsed?: "after-1h" | "after-6h";
  warned?: "12h" | "1h";
}

export function nextReminder(schedule: Schedule, now: number, eta: bigint, firstSent: number | null) {
  const remaining = eta * 1000n - BigInt(now);
  if (remaining <= 0n) return;
  const age = firstSent === null ? 0 : now - firstSent;
  let relative: Schedule["elapsed"];
  if (schedule.unusual && age >= 3600000) {
    const due = age >= 21600000 ? "after-6h" : "after-1h";
    if (schedule.elapsed !== "after-6h" && schedule.elapsed !== due) {
      schedule.elapsed = due;
      relative = due;
    }
  }
  if (remaining < 3600000n && schedule.warned !== "1h") {
    schedule.warned = "1h";
    return "1h";
  }
  if (remaining < 43200000n && !schedule.warned) {
    schedule.warned = "12h";
    return "12h";
  }
  return relative;
}

export interface GuardRoutes {
  guard: Address;
  routes: ReadonlyMap<Address, Routes>;
}
