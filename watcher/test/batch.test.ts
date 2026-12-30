import { getAddressDecoder, type Address } from "@solana/kit";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { watcherDirectory } from "../src/config.js";
import type { Guard, Proposal } from "../src/guard-fixture.js";
import { handleAck, runCycle, type WatchJob } from "../src/loop.js";
import { MeteredRpc, RpcQuota } from "../src/rpc.js";
import { WatcherStore } from "../src/store.js";

const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });

// Synthetic fixture keys only. These do not represent a PDA derivation.
function key(group: number, i: number) {
  const bytes = new Uint8Array(32);
  bytes.set([group, i, i >> 8]);
  return getAddressDecoder().decode(bytes);
}

function fixture(size: number, retries = 0) {
  mkdirSync(watcherDirectory(), { recursive: true });
  const dir = mkdtempSync(join(watcherDirectory(), "batch-"));
  let store = new WatcherStore(dir);
  cleanup.push(() => { store.close(); rmSync(dir, { recursive: true }); });
  const state = { now: 1200000, delay: 0, mode: "", attempts: 0, failed: "", slow: 0 };
  const clock = { now: () => state.now, sleep: async (ms: number) => { state.now += ms; } };
  const guards: Guard[] = Array.from({ length: size }, (_, i) => ({
    address: key(1, i), creator: key(5, i), operator: key(6, i), guard_id: BigInt(i),
    guardians: [key(3, i)], guardian_count: 1, guardian_threshold: 1,
    mode: 0, mode_epoch: 1, proposal_count: 0n, operator_delay: 86400n, guardian_delay: 3600n,
    authority_bump: 1, bump: 2, fast_track_threshold: 0,
  }));
  const byAddress = new Map(guards.map(g => [g.address, g]));
  const proposals = new Map<Address, Proposal>();
  const calls: number[] = [];
  const messages: { at: number; to: string; event: string; text: string }[] = [];
  const operator = { channel: "discord" as const, destination: "ops" };
  const health = { resource: "guards", operator };
  const proposalHealth = { resource: "proposals", operator };
  function proposalAddress(guard: Address, index: bigint) {
    return key(2 + Number(index), Number(byAddress.get(guard)!.guard_id));
  }
  function add(i: number, patch: Partial<Proposal> = {}) {
    const g = guards[i];
    const index = g.proposal_count++;
    const row: Proposal = { guard: g.address, index, proposer: g.operator, by_guardian: false,
      mode_epoch: g.mode_epoch, action: { name: "UpdateConfig", params: { threshold: 1n } },
      created_at: BigInt(Math.floor(state.now / 1000)), eta: 100000n, approvals: 0, status: 0,
      executed_at: 0n, fast_track: false, ...patch };
    proposals.set(proposalAddress(g.address, index), row);
    return row;
  }
  function meter<T>(table: Map<Address, T>, name: string) {
    return new MeteredRpc<T | null>({
      credit_budget_monthly: 1000000, prices: { getMultipleAccounts: 1 }, retries,
      timeout_ms: 2000, backoff_ms: 10,
    }, { reserve: (...args) => store.reserve(...args) }, () => 0, async keys => {
      calls.push(keys.length);
      state.now += state.delay;
      state.attempts++;
      if (state.mode === "quota") throw new RpcQuota();
      if (state.mode === name) throw Error("transport");
      if (state.mode === "short" && name === "proposal") return [];
      if (state.mode === "once" && name === "proposal") {
        state.mode = "";
        throw Error("temporary");
      }
      return keys.map(k => table.get(k) ?? null);
    }, clock);
  }
  const batch = { guards: meter(byAddress, "guard"), proposals: meter(proposals, "proposal"), proposalAddress };
  const jobs = guards.map((g, i) => ({
    guard: g.address, config: { name: "Synthetic" }, health, proposalHealth, batch,
    routes: new Map([[g.guardians[0], {
      primary: { channel: "telegram" as const, destination: "t" + i },
      additional: [{ channel: "discord" as const, destination: "d" + i }],
      identities: [{ channel: "telegram" as const, userId: "u" + i }],
    }]]),
    matches: () => false,
    readGuard: async () => (await batch.guards.getMultipleAccounts([g.address]))[0]!,
    source: { kind: "fixture" as const, firstIndex: 0n, read: async (indices: readonly bigint[]) => {
      const rows = await batch.proposals.getMultipleAccounts(indices.map(n => proposalAddress(g.address, n)));
      return new Map(indices.map((n, j) => [n, rows[j]]));
    } },
  }));
  const send = async (to: string, text: string) => {
    if (state.failed === to) throw new Error("offline");
    state.now += state.slow;
    messages.push({ at: state.now, to, event: text.match(/\bE\d+\b/)![0], text });
  };
  const cycle = async (list: WatchJob[] = jobs) => {
    calls.length = 0;
    return runCycle({ store, jobs: list, clock, senders: { telegram: send, discord: send } });
  };
  const restart = () => { store.close(); store = new WatcherStore(dir); };
  const ack = (userId: string, text: string) => handleAck({ userId, text, channel: "telegram" }, jobs, store, clock);
  return { guards, byAddress, proposals, state, batch, calls, messages, cycle, add, jobs, restart, ack,
    counts: () => ["snapshot", "ack", "outbox"].map(table =>
      store["db"].prepare("SELECT count(*) FROM " + table).pluck().get()),
    usage: () => store.usage("1970-01").local };
}

it.each([25, 1000])("P0.4 AC1 AC9 100 Guards at %i ms through runCycle", async delay => {
  const f = fixture(100);
  await f.cycle();
  const baseline = [...f.calls];
  f.guards.forEach((_, i) => f.add(i));
  f.state.now += 120000;
  f.state.delay = delay;
  await f.cycle();
  const created = [...f.calls];
  const first = f.messages[0].at - 1200000;
  const last = f.messages.at(-1)!.at - 1200000;
  await f.cycle();
  const pending = [...f.calls];
  f.add(0);
  await f.cycle();
  const widths = (calls: number[]) => [calls.length, Math.max(...calls)];
  console.log(JSON.stringify({ delay, first, last, baseline: widths(baseline), created: widths(created),
    pending: widths(pending), pending101: widths(f.calls), credits: f.usage() }));
  expect(baseline).toEqual([100]);
  expect(created).toEqual([100, 100]);
  expect(pending).toEqual([100, 100]);
  expect(f.calls).toEqual([100, 100, 1]);
  expect(f.usage()).toBe(8);
  expect(f.messages).toHaveLength(101);
  expect(first).toBe(120000 + 2 * delay);
  expect(last).toBeLessThanOrEqual(300000);
}, 20_000); // WSL cần hơn 5 giây khi chạy cả bộ

it.each([0, 1, 99, 100, 101, 201])("AC9 AC18 %i Pending from one Guard preserve positions", async count => {
  const f = fixture(1);
  await f.cycle();
  for (let i = 0; i < count; i++) f.add(0);
  await f.cycle();
  expect(f.calls).toEqual([1, ...Array(Math.floor(count / 100)).fill(100), ...(count % 100 ? [count % 100] : [])]);
  expect(f.messages).toHaveLength(count);
});

it("AC9 AC12 separates contexts, retries a single batch, holds gaps and rejects swapped rows", async () => {
  const f = fixture(3, 1);
  f.jobs[2].batch = { ...f.batch };
  await f.cycle();
  expect(f.calls).toEqual([2, 1]);
  const p = f.add(0);
  const q = f.add(1);
  const k = f.batch.proposalAddress(p.guard, 0n);
  const h = f.batch.proposalAddress(q.guard, 0n);
  f.proposals.delete(k);
  f.state.mode = "once";
  await f.cycle();
  expect(f.calls).toEqual([2, 1, 2, 2]);
  expect(f.messages.map(m => m.to)).toEqual(["t1"]);
  f.proposals.set(k, q);
  f.proposals.set(h, p);
  expect((await f.cycle()).failures).toHaveLength(2);
  f.proposals.set(k, p);
  f.proposals.set(h, q);
  f.state.mode = "short";
  expect((await f.cycle()).failures).toHaveLength(2);
  f.restart();
  f.state.mode = "";
  await f.cycle();
  expect(f.messages.map(m => m.to)).toEqual(["t1", "t0"]);
  f.jobs[0].batch = { ...f.batch, proposalAddress: () => h };
  expect((await f.cycle()).failures).toEqual([p.guard]);
});

it("P0.1 P0.2 AC5 batched E7 precedes Proposal failure, retains gaps and denies revoked ACK", async () => {
  const f = fixture(2);
  await f.cycle();
  f.add(0);
  f.add(1);
  await f.cycle();
  const g = f.guards[0];
  const added = key(9, 0);
  g.guardians = [added];
  g.mode = 1;
  g.mode_epoch++;
  const other = f.guards[1];
  other.mode = 1;
  other.mode_epoch++;
  f.add(0, { mode_epoch: 2 });
  f.state.mode = "proposal";
  f.state.delay = 1000;
  const at = f.state.now;
  expect(await f.cycle()).toMatchObject({ blocked: 2, failures: [g.address, other.address] });
  expect(f.messages.filter(m => m.event === "E7").map(m => [m.to, m.at - at])).toEqual([["t1", 1000], ["d1", 1000]]);
  expect(f.ack("u0", "/ack 0 " + g.address)).not.toBe("Đã xem");
  f.restart();
  f.state.mode = "";
  g.mode = 0;
  g.mode_epoch++;
  f.jobs[0].routes.set(added, { primary: { channel: "telegram", destination: "next" },
    additional: [], identities: [] });
  await f.cycle();
  await f.cycle();
  expect(f.messages.filter(m => m.to === "next").map(m => m.event)).toEqual(["E8", "E1"]);
  expect(f.messages.filter(m => m.event === "E7")).toHaveLength(2);
});

it("P0.3 AC8 one E13 for one failed batched resource across restart", async () => {
  const f = fixture(100);
  f.state.mode = "guard";
  await f.cycle();
  f.state.now += 900000;
  await f.cycle();
  expect(f.messages).toEqual([]);
  f.state.now++;
  await f.cycle();
  f.restart();
  await f.cycle();
  expect(f.messages.map(m => [m.event, m.to])).toEqual([["E13", "ops"]]);
  f.state.mode = "quota";
  await f.cycle();
  f.state.mode = "guard";
  f.state.now += 900001;
  await f.cycle();
  expect(f.messages).toHaveLength(1);
});

it("AC9 AC12 derives the monthly forecast from the metered poll and explicit extra reads", async () => {
  const f = fixture(2);
  await f.cycle();
  f.add(0);
  f.add(1);
  await f.cycle();
  const before = f.usage();
  await f.cycle();
  const regular = f.usage() - before;
  expect(regular).toBe(2);
  const project = (days: number, extraBatch = 0, dailyRetries = 1) =>
    days * (720 * (regular + extraBatch) + 72 * 2 + 2 + dailyRetries);
  expect([project(30), project(31), project(30, 1), project(30, 0, 720)])
    .toEqual([47610, 49197, 69210, 69180]);
});

it("AC4 recovers only the latest due reminder per destination before ETA", async () => {
  const f = fixture(1);
  await f.cycle();
  f.add(0);
  await f.cycle();
  f.state.failed = "t0";
  f.state.now += 3600000;
  await f.cycle();
  f.restart();
  f.state.failed = "";
  f.state.now += 18000000;
  await f.cycle();
  expect(f.messages.map(m => m.text.split(" ").at(-1)).slice(1)).toEqual(["after-6h"]);
  f.state.failed = "t0";
  f.state.now = 100000000 - 43199000;
  await f.cycle();
  f.state.failed = "";
  f.state.now = 100000000 - 3599000;
  await f.cycle();
  expect(f.messages.filter(m => m.event === "E10").map(m => m.text.split(" ").at(-1))).toEqual(["12h", "1h", "1h"]);
});

it("demo offline A AC4 AC5 AC7 retries one destination, ACK, lockdown and restart", async () => {
  const f = fixture(1);
  const g = f.guards[0];
  const second = key(8, 1);
  g.guardians = [...g.guardians, second];
  g.guardian_count++;
  f.jobs[0].routes.set(second, {
    primary: { channel: "telegram", destination: "t1" },
    additional: [{ channel: "discord", destination: "d1" }], identities: [],
  });
  await f.cycle();
  expect(f.messages).toHaveLength(0);
  f.add(0);
  f.state.failed = "t1";
  expect((await f.cycle()).failedDeliveries).toBe(1);
  f.state.failed = "";
  await f.cycle();
  expect(f.messages.map(m => m.to)).toEqual(["t0", "t1"]);
  f.state.now += 3600000;
  await f.cycle();
  expect(f.messages.slice(2).map(m => m.text.split(" ").at(-1))).toEqual(["after-1h", "after-1h"]);
  expect(f.ack("u0", "/ack 0")).toBe("Đã xem");
  f.state.now += 18000000;
  await f.cycle();
  expect(f.messages).toHaveLength(4);
  g.mode = 1;
  g.mode_epoch++;
  await f.cycle();
  expect(f.messages.filter(m => m.event === "E7").map(m => m.to)).toEqual(["t0", "d0", "t1", "d1"]);
  const before = f.counts();
  f.restart();
  expect(f.counts()).toEqual(before);
  await f.cycle();
  expect(f.messages).toHaveLength(8);
  expect(f.usage()).toBe(13);
  console.log(JSON.stringify({ scenario: "A", before, after: f.counts(), credits: f.usage(),
    sent: f.messages.map(m => [m.at, m.to, m.event]) }));
});

it("demo offline B AC4 AC18 distinguishes two Guards with index zero through ETA milestones", async () => {
  const f = fixture(2);
  await f.cycle();
  for (const [i, g] of f.guards.entries()) f.add(i, { by_guardian: true, proposer: g.guardians[0] });
  expect((await f.cycle()).failures).toEqual([]);
  expect(f.messages.map(m => m.event)).toEqual(["E2", "E2"]);
  expect(f.ack("u0", "/ack 0")).toContain("<Guard>");
  expect(f.ack("u0", "/ack 0 " + f.guards[0].address)).toBe("Đã xem");
  f.state.now = 100000000 - 43199000;
  await f.cycle();
  const before = f.counts();
  f.restart();
  expect(f.counts()).toEqual(before);
  f.state.now = 100000000 - 3599000;
  await f.cycle();
  expect(f.messages.filter(m => m.event === "E10").map(m => m.to)).toEqual(["t1", "d1", "t1", "d1"]);
  for (const p of f.proposals.values()) if (p.guard === f.guards[1].address) p.status = 2;
  await f.cycle();
  expect(f.messages.filter(m => m.event === "E4").map(m => m.to)).toEqual(["t1"]);
  expect(f.usage()).toBe(9);
  console.log(JSON.stringify({ scenario: "B", before, after: f.counts(), credits: f.usage(),
    sent: f.messages.map(m => [m.at, m.to, m.event]) }));
});

it("AC1 slow destination and retry add to the first and final receipt latency", async () => {
  const f = fixture(2, 1);
  await f.cycle();
  f.add(0);
  f.add(1);
  Object.assign(f.state, { now: 1320000, delay: 1000, slow: 5000, mode: "once" });
  await f.cycle();
  expect(f.calls).toEqual([2, 2, 2]);
  expect(f.messages.map(m => m.at - 1200000)).toEqual([128010, 133010]);
});

it("AC4 rejects malformed, overflow, unknown and terminal ACKs", async () => {
  const f = fixture(1);
  await f.cycle();
  const row = f.add(0);
  await f.cycle();
  for (const text of ["00", "-1", "0.0", "+0", "18446744073709551616", "0 invalid", "1", "0 extra words"]) {
    expect(f.ack("u0", "/ack " + text)).not.toBe("Đã xem");
  }
  row.status = 2;
  await f.cycle();
  expect(f.ack("u0", "/ack 0")).toContain("Không có đề xuất");
  expect(f.counts()[1]).toBe(0);
});

it("AC4 denies ACK while the Pending row is missing and accepts after it returns", async () => {
  const f = fixture(1);
  await f.cycle();
  const row = f.add(0);
  await f.cycle();
  const key = f.batch.proposalAddress(row.guard, row.index);
  f.proposals.delete(key);
  await f.cycle();
  f.restart();
  expect(f.ack("u0", "/ack 0")).not.toBe("Đã xem");
  f.proposals.set(key, row);
  await f.cycle();
  expect(f.ack("u0", "/ack 0")).toBe("Đã xem");
});

it("AC5 AC13 does not retry to an absent Guard before checking current routes", async () => {
  const f = fixture(2);
  await f.cycle();
  f.add(0);
  f.state.failed = "t0";
  await f.cycle();
  f.restart();
  f.state.failed = "";
  f.add(1);
  await f.cycle([f.jobs[1]]);
  expect(f.messages.map(m => m.to)).toEqual(["t1"]);
  await f.cycle();
  expect(f.messages.map(m => m.to)).toEqual(["t1", "t0"]);
});
