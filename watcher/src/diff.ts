import { isDeepStrictEqual } from "node:util";
import type { Address } from "@solana/kit";
import {
  indexSeed, upgradeVotesMissing, validateGuard, validateProposal, type FixtureSource, type Guard, type Proposal,
} from "./guard-fixture.js";
import type { HashEvidence, Matches } from "./expectations.js";
import type { Clock } from "./rpc.js";
import type { Intent, WatcherStore } from "./store.js";

import { formatAlert, nextReminder, type AlertConfig, type Level, type Routes, type Schedule } from "./alerts.js";
type Event = "E1" | "E2" | "E3" | "E4" | "E5" | "E6" | "E7" | "E8" | "E9" | "E10";
export interface Context {
  config?: AlertConfig;
  clock: Pick<Clock, "now">;
  store: Pick<WatcherStore, "snapshot" | "save" | "acknowledged" | "firstSent">;
  routes: ReadonlyMap<Address, Routes>;
  matches: Matches;
  hashFor?: (proposal: Proposal) => HashEvidence | undefined;
}

interface Tracked extends Schedule {
  index: bigint;
  proposal?: Proposal;
  missing?: boolean;
}
interface Snapshot {
  guard: Guard;
  firstIndex: bigint;
  revision: bigint;
  cursor?: bigint;
  pending: Tracked[];
  completed: Proposal[];
  /** Đề xuất đã thực thi có đổi quyền hoặc nâng cấp, giữ qua các vòng để giải thích E11/E12. */
  executions?: Proposal[];
}

const LOGGED_ACTIONS = ["UpgradeProgram", "SetProgramAuthority", "SetTokenAuthority"];
const EXECUTION_LOG = 50;

/** Nhật ký thực thi của một Guard, đọc từ snapshot (dùng cho kiểm account, E11/E12). */
export function executionsOf(raw: unknown): Proposal[] {
  return restore(raw)?.executions ?? [];
}

function encode(state: Snapshot) {
  return JSON.stringify(state, (_, value) => typeof value === "bigint" ? { bigint: String(value) } : value);
}

export function restore(raw: unknown): Snapshot | undefined {
  if (typeof raw !== "string") return;
  return JSON.parse(raw, (_, value) =>
    value && typeof value.bigint === "string" && Object.keys(value).length === 1 ? BigInt(value.bigint) : value);
}

function configuration(guard: Guard) {
  return [guard.operator, guard.guardians, guard.guardian_threshold, guard.operator_delay, guard.guardian_delay,
    guard.fast_track_threshold];
}

export function beginFixture(guard: Guard, source: FixtureSource, context: Context) {
  if (source.kind !== "fixture" && source.kind !== "idl") throw new Error("Unknown Guard source");
  validateGuard(guard);
  indexSeed(source.firstIndex);
  const { store, routes, matches } = context;
  const previous = restore(store.snapshot(guard.address, "guard-fixture"));
  if (previous && (previous.firstIndex !== source.firstIndex ||
      previous.guard.proposal_count > guard.proposal_count || previous.guard.mode_epoch > guard.mode_epoch)) {
    throw new Error("Inconsistent Guard snapshot");
  }
  const nowMs = context.clock.now();
  const now = BigInt(Math.floor(nowMs / 1000));
  const stopped: bigint[] = [];
  const superseded: { index: bigint; urgent: boolean }[] = [];
  const revision = (previous?.revision ?? 0n) + 1n;
  const pending: Tracked[] = [];
  const completed: Proposal[] = [];
  const alerts: Intent[] = [];
  const blocked: { key: string; detail: string }[] = [];
  const hashes = new Map<bigint, HashEvidence | undefined>();
  function evidence(proposal: Proposal) {
    if (!hashes.has(proposal.index)) {
      const actual = context.hashFor?.(proposal);
      hashes.set(proposal.index, actual && {
        ...actual, expectedSha256: matches.expectedHash?.(proposal, now) ?? actual.expectedSha256,
      });
    }
    return hashes.get(proposal.index);
  }
  const events: Event[] = [];

  function emit(event: Event, level: Level, proposal?: Proposal, reminder = "initial", note?: string) {
    events.push(event);
    let subject: Intent["subject"] = `transition:config:${revision}`;
    if (proposal) subject = `proposal:${proposal.index}`;
    else if (event === "E7" || event === "E8") subject = `epoch:${guard.mode_epoch}`;
    const message = formatAlert(guard.address, event, level, reminder, context.config, proposal,
      proposal && evidence(proposal), undefined, note);
    for (const guardian of guard.guardians) {
      const route = routes.get(guardian);
      if (!route) {
        blocked.push({ key: ["blocked", subject, event, reminder, guardian].join(":"),
          detail: JSON.stringify({ guardian, event, subject, reminder, message, observedAt: nowMs, epoch: guard.mode_epoch }) });
        continue;
      }
      const contacts = level === "Khẩn cấp" ? [route.primary, ...route.additional] : [route.primary];
      for (const contact of contacts) {
        alerts.push({
          ...contact, subject, event, reminder, message,
          expiresAt: proposal && (event === "E10" || (reminder !== "initial" && (event === "E1" || event === "E2")))
            ? proposal.eta : undefined,
        });
      }
    }
  }

  if (previous) {
    if (guard.mode !== previous.guard.mode) {
      if (guard.mode === 1) emit("E7", "Khẩn cấp");
      else emit("E8", "Cảnh báo");
    }
    if (!isDeepStrictEqual(configuration(previous.guard), configuration(guard))) emit("E9", "Cảnh báo");
  }

  function observe(tracked: Tracked, incoming?: Proposal | null) {
    const old = tracked.proposal;
    const proposal = incoming ?? old;
    if (!proposal) {
      pending.push(tracked);
      return;
    }
    validateProposal(proposal, guard, tracked.index);
    const ack = store.acknowledged(guard.address, String(proposal.index));
    const matched = () => matches(proposal, now, evidence(proposal));
    if (!old) {
      tracked.unusual = proposal.by_guardian || !matched();
      if (proposal.by_guardian) emit("E2", "Cảnh báo", proposal);
      else emit("E1", tracked.unusual ? "Cảnh báo" : "Thông tin", proposal);
    }
    // Phiếu có sẵn ngay lần đầu thấy đề xuất chỉ báo riêng khi nó sắp hoặc đã đủ để cài code ngay.
    const missingVotes = upgradeVotesMissing(guard, proposal, now);
    const nearlyFast = missingVotes !== null && missingVotes <= 1;
    if (proposal.approvals & ~(old?.approvals ?? 0) && (old || nearlyFast)) {
      let level: Level = "Thông tin";
      if (nearlyFast) level = matched() ? "Cảnh báo" : "Khẩn cấp";
      emit("E3", level, proposal, `bitmap:${proposal.approvals}`, !nearlyFast ? undefined : missingVotes === 0
        ? "Đường nhanh: đã đủ phiếu, code mới cài được ngay, không chờ ETA"
        : "Đường nhanh: chỉ còn thiếu 1 phiếu là cài được code mới ngay, không chờ ETA");
    }

    if (proposal.status !== 0) {
      stopped.push(proposal.index);
      completed.push(proposal);
    }
    if (proposal.status === 2) {
      emit("E4", "Thông tin", proposal);
      return;
    }
    if (proposal.status === 1) {
      if (proposal.fast_track) emit("E6", matched() ? "Cảnh báo" : "Khẩn cấp", proposal);
      else emit("E5", ack ? "Thông tin" : "Khẩn cấp", proposal);
      return;
    }

    if (ack || guard.mode === 1 || proposal.mode_epoch !== guard.mode_epoch || proposal.eta <= now) {
      stopped.push(proposal.index);
    } else {
      const first = tracked.unusual ? store.firstSent(guard.address, proposal.index) : null;
      const due = nextReminder(tracked, nowMs, proposal.eta, first);
      if (due) superseded.push({ index: proposal.index, urgent: due === "1h" || due === "12h" });
      if (due === "1h" || due === "12h") emit("E10", "Khẩn cấp", proposal, due);
      else if (due) emit(proposal.by_guardian ? "E2" : "E1", "Cảnh báo", proposal, due);
    }
    pending.push({ ...tracked, proposal, missing: incoming == null });
  }

  const known = previous?.pending ?? [];
  if (!previous) {
    const indices = new Set<bigint>();
    for (const proposal of source.initialPending ?? []) {
      validateProposal(proposal, guard, proposal.index);
      if (proposal.status !== 0 || indices.has(proposal.index) || proposal.index < source.firstIndex ||
          proposal.index >= source.firstIndex + guard.proposal_count) throw new Error("Invalid baseline");
      indices.add(proposal.index);
      known.push({ index: proposal.index, proposal });
    }
  }
  const cursor = previous?.cursor ?? previous?.guard.proposal_count ?? guard.proposal_count;
  const active = new Set<string>();
  for (const guardian of guard.guardians) {
    const route = routes.get(guardian);
    if (route) for (const contact of [route.primary, ...route.additional]) {
      active.add(JSON.stringify([contact.channel, contact.destination]));
    }
  }
  const stale = known.filter(({ proposal }) => guard.mode === 1 ||
    proposal && (proposal.mode_epoch !== guard.mode_epoch || proposal.eta <= now));
  const checkpoint = encode({ guard, firstIndex: source.firstIndex, revision, cursor,
    pending: known, completed: previous?.completed ?? [], executions: previous?.executions ?? [] });
  store.save(guard.address, "guard-fixture", checkpoint, alerts, stale.map(row => row.index),
    { routes: active, epoch: guard.mode_epoch, blocked });
  let missing = blocked.length;
  blocked.length = alerts.length = 0;

  function* requests() {
    yield* known;
    for (let ordinal = cursor; ordinal < guard.proposal_count; ordinal++) {
      const index = source.firstIndex + ordinal;
      indexSeed(index);
      yield { index };
    }
  }

  function finish() {
    const snapshot = {
      guard, firstIndex: source.firstIndex, revision, pending,
      completed: completed.length ? completed : previous?.completed ?? [],
      executions: [
        ...previous?.executions ?? [],
        ...completed.filter((p) => p.status === 1 && LOGGED_ACTIONS.includes(p.action.name)),
      ].slice(-EXECUTION_LOG),
    };
    store.save(guard.address, "guard-fixture", encode(snapshot), alerts, stopped,
      { expected: checkpoint, blocked, superseded });
    missing += blocked.length;
    return events;
  }

  return { requests, observe, finish, missing: () => missing, urgent: events.includes("E7") };
}

export async function refreshFixture(work: ReturnType<typeof beginFixture>, source: FixtureSource) {
  const batch: Tracked[] = [];
  async function refresh() {
    const rows = await source.read(batch.map(({ index }) => index));
    for (const item of batch) work.observe(item, rows.get(item.index));
    batch.length = 0;
  }
  for (const item of work.requests()) {
    batch.push(item);
    if (batch.length === 100) await refresh();
  }
  if (batch.length) await refresh();
  return work.finish();
}

export function pollFixture(guard: Guard, source: FixtureSource, context: Context) {
  return refreshFixture(beginFixture(guard, source, context), source);
}
