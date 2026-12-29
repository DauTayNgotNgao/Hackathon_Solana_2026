import type { Address } from "@solana/kit";
import { beginFixture, refreshFixture } from "./diff.js";
import type { Guard, Proposal } from "./guard-fixture.js";
import type { LoopOptions, WatchJob } from "./loop.js";
import { observed } from "./monitor.js";
import type { MeteredRpc } from "./rpc.js";
import { dispatch } from "./store.js";

// One object per compatible fixture source (network, commitment, context, schema and slice).
// Guard and Proposal reads are deliberately separate, both full rows.
export interface FixtureBatch {
  guards: MeteredRpc<Guard | null>;
  proposals: MeteredRpc<Proposal | null>;
  proposalAddress(guard: Address, index: bigint): Address | Promise<Address>;
}

type Work = ReturnType<typeof beginFixture>;
interface Task { job: WatchJob; work: Work }
interface Request extends Task {
  key: Address;
  tracked: Parameters<Work["observe"]>[0];
}

function groups(jobs: readonly WatchJob[]) {
  const result = new Map<FixtureBatch | WatchJob, WatchJob[]>();
  for (const job of jobs) {
    const key = job.batch ?? job;
    const group = result.get(key);
    if (!group) result.set(key, [job]);
    else {
      for (const field of ["health", "proposalHealth"] as const) {
        const a = group[0][field], b = job[field];
        if (a?.resource !== b?.resource || a?.operator.channel !== b?.operator.channel ||
            a?.operator.destination !== b?.operator.destination) throw new Error("Inconsistent RPC resource");
      }
      group.push(job);
    }
  }
  return result.values();
}

export async function pollJobs({ jobs, clock, store, senders }: LoopOptions) {
  const failed = new Set<WatchJob>();
  const tasks: Task[][] = [];
  function fail(error: unknown, job: WatchJob) {
    if (error instanceof Error && "code" in error && String(error.code).startsWith("SQLITE_")) throw error;
    failed.add(job);
  }

  store.suspendGuardDeliveries();
  for (const group of groups(jobs)) {
    const ready: Task[] = [];
    tasks.push(ready);
    for (let start = 0; start < group.length; start += 100) {
      const chunk = group.slice(start, start + 100);
      const first = chunk[0];
      const batch = first.batch;
      let rows: readonly (Guard | null)[];
      try {
        rows = await observed(store, clock, first.health, first, async () =>
          batch ? batch.guards.getMultipleAccounts(chunk.map(j => j.guard)) : [await first.readGuard()]);
      } catch (error) {
        for (const job of chunk) fail(error, job);
        continue;
      }
      chunk.forEach((job, i) => {
        try {
          const row = rows[i];
          if (!row || row.address !== job.guard) throw new Error("Unexpected Guard");
          const work = beginFixture(row, job.source, { ...job, store, clock });
          ready.push({ job, work });
        } catch (error) {
          fail(error, job);
        }
      });
    }
  }

  // Never wait for a slow Proposal transport before delivering a known lockdown.
  const now = () => clock.now();
  let failedDeliveries = await dispatch(store, senders, now, true);
  let blocked = 0;
  for (const ready of tasks) {
    if (!ready.length) continue;
    const first = ready[0].job;
    const batch = first.batch;
    const health = first.proposalHealth ?? first.health;
    if (!batch) {
      const { job, work } = ready[0];
      try {
        await refreshFixture(work, { ...job.source, read: indices =>
          observed(store, clock, health, job, () => job.source.read(indices)) });
      } catch (error) {
        fail(error, job);
      }
      blocked += work.missing();
      continue;
    }

    const queue: Request[] = [];
    async function flush(source: FixtureBatch) {
      const chunk = queue.splice(0);
      let rows: readonly (Proposal | null)[];
      try {
        rows = await observed(store, clock, health, first, () =>
          source.proposals.getMultipleAccounts(chunk.map(item => item.key)));
      } catch (error) {
        for (const { job } of chunk) fail(error, job);
        return;
      }
      chunk.forEach(({ job, work, tracked }, i) => {
        if (failed.has(job)) return;
        try {
          work.observe(tracked, rows[i]);
        } catch (error) {
          fail(error, job);
        }
      });
    }

    for (const task of ready) {
      try {
        for (const tracked of task.work.requests()) {
          const key = await batch.proposalAddress(task.job.guard, tracked.index);
          queue.push({ ...task, key, tracked });
          if (queue.length === 100) await flush(batch);
          if (failed.has(task.job)) break;
        }
      } catch (error) {
        fail(error, task.job);
      }
    }
    if (queue.length) await flush(batch);
    for (const { job, work } of ready) {
      try {
        if (!failed.has(job)) work.finish();
      } catch (error) {
        fail(error, job);
      }
      blocked += work.missing();
    }
  }
  failedDeliveries += await dispatch(store, senders, now, false);
  const failures = jobs.filter(job => failed.has(job)).map(job => job.guard);
  return { failures, failedDeliveries, ...(blocked ? { blocked } : {}) };
}
