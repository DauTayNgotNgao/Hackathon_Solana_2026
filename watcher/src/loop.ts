import { observed, type RpcHealth } from "./monitor.js";
import type { Address } from "@solana/kit";
import type { AlertConfig, GuardRoutes } from "./alerts.js";
import { beginFixture, refreshFixture, restore, type Context } from "./diff.js";
import type { FixtureSource, Guard } from "./guard-fixture.js";
import type { Clock } from "./rpc.js";
import { dispatch, type Intent, type Sender, type WatcherStore } from "./store.js";

export interface WatchJob extends GuardRoutes {
  config: AlertConfig;
  health?: RpcHealth;
  proposalHealth?: RpcHealth;
  readGuard(): Promise<Guard>;
  source: FixtureSource;
  matches: Context["matches"];
  hashFor?: Context["hashFor"];
}

export interface AuthenticatedCommand {
  channel: Intent["channel"];
  userId: string;
  text: string;
}

export function handleAck(
  command: AuthenticatedCommand, jobs: readonly GuardRoutes[], store: WatcherStore, clock: Pick<Clock, "now">,
) {
  const match = /^\/ack\s+(0|[1-9]\d{0,19})(?:\s+(\S+))?$/.exec(command.text.trim());
  if (!match || BigInt(match[1]) >= 2n ** 64n) return "Dùng /ack <index> [Guard]";
  const [, index, explicit] = match;
  const candidates = [];
  for (const job of jobs) {
    if (explicit && job.guard !== explicit) continue;
    const raw = store.snapshot(job.guard, "guard-fixture");
    if (typeof raw !== "string") continue;
    const snapshot = restore(raw);
    if (!snapshot) continue;
    const pending = snapshot.pending.find((row) => row.index === BigInt(index));
    if (pending) candidates.push({ job, snapshot, pending, raw });
  }
  if (candidates.length > 1) return `Có nhiều Guard. Dùng /ack ${index} <Guard>`;
  const selection = candidates[0];
  if (!selection?.pending.proposal) return "Không có đề xuất đang chờ";
  const { job, snapshot } = selection;
  const permitted = snapshot.guard.guardians.some((guardian: Address) =>
    job.routes.get(guardian)?.identities?.some((identity) =>
      identity.channel === command.channel && !!identity.userId && identity.userId === command.userId));
  if (snapshot.cursor !== undefined || selection.pending.proposal.mode_epoch !== snapshot.guard.mode_epoch || !permitted) return "Không có quyền xác nhận";
  const actor = `${command.channel}:${command.userId}`;
  const saved = store.acknowledge(job.guard, index, actor, clock.now(), selection.raw);
  if (saved === null) return "Không có quyền xác nhận";
  return saved ? "Đã xem" : "Đã xác nhận trước đó";
}

export interface LoopOptions {
  jobs: readonly WatchJob[];
  clock: Clock;
  store: WatcherStore;
  senders: Record<Intent["channel"], Sender>;
}

export async function runCycle({ jobs, clock, store, senders }: LoopOptions) {
  const failures: Address[] = [];
  let blocked = 0;
  for (const job of jobs) {
    store.suspend(job.guard);
    try {
      const guard = await observed(store, clock, job.health, job, () => job.readGuard());
      if (guard.address !== job.guard) throw new Error("Unexpected Guard");
      const work = beginFixture(guard, job.source, { ...job, store, clock });
      try {
        await refreshFixture(work, { ...job.source, read: indices =>
          observed(store, clock, job.proposalHealth ?? job.health, job, () => job.source.read(indices)) });
      } finally {
        blocked += work.missing();
      }
    } catch (error) {
      if (error instanceof Error && "code" in error && String(error.code).startsWith("SQLITE_")) throw error;
      failures.push(job.guard);
    }
  }
  const failedDeliveries = await dispatch(store, senders, () => clock.now());
  return { failures, failedDeliveries, ...(blocked ? { blocked } : {}) };
}

export async function runLoop(options: LoopOptions, intervalMs: number, signal: AbortSignal) {
  if (!Number.isSafeInteger(intervalMs) || intervalMs <= 0) throw new Error("Invalid polling interval");
  while (!signal.aborted) {
    const { failures, failedDeliveries, blocked } = await runCycle(options);
    if (failures.length || failedDeliveries || blocked) {
      console.error("Watcher cycle failed", { guards: failures.length, deliveries: failedDeliveries, blocked });
    }
    if (!signal.aborted) await options.clock.sleep(intervalMs);
  }
}
