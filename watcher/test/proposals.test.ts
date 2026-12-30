import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { address } from "@solana/kit";
import { stringify } from "yaml";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { guardRouting, watcherDirectory } from "../src/config.js";
import { handleAck, runCycle, runLoop, type WatchJob } from "../src/loop.js";
import { MeteredRpc, RpcQuota } from "../src/rpc.js";
import { pollFixture } from "../src/diff.js";
import { loadExpectations, type ExpectationConfig } from "../src/expectations.js";
import { indexSeed, upgradeVotesMissing, validateGuard, validateProposal, type Guard, type Proposal } from "../src/guard-fixture.js";
import { dispatch, WatcherStore } from "../src/store.js";

const a = address("11111111111111111111111111111111");
const b = address("BPFLoaderUpgradeab1e11111111111111111111111");
const operator = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const start = 9007199254740997n;
const params = { program: a, buffer: b, spill: operator };
const sha256 = "a".repeat(64);
const base: Guard = {
  address: a, creator: b, guard_id: 2n ** 64n - 1n, operator, guardians: [a, b],
  guardian_count: 2, guardian_threshold: 2, operator_delay: 86400n, guardian_delay: 3600n,
  mode: 0, mode_epoch: 1, proposal_count: 0n, authority_bump: 255, bump: 125, fast_track_threshold: 0,
};

function proposal(index = start, patch: Partial<Proposal> = {}): Proposal {
  return {
    guard: a, index, proposer: operator, by_guardian: false, mode_epoch: 1,
    action: { name: "UpgradeProgram", params }, created_at: 1000n, eta: 100000n,
    approvals: 0, status: 0, fast_track: false, executed_at: 0n, ...patch,
  };
}

const entry = { guard: a, action: "UpgradeProgram", params, sha256, reason: "release", valid_until: 605700 };
let root: string;
let store: WatcherStore;
let now: number;
let guard: Guard;
const rows = new Map<bigint, Proposal | null>();
const read = vi.fn(async (indices: readonly bigint[]) =>
  new Map(indices.map((index) => [index, rows.get(index) ?? null])));
const routes = new Map([a, b].map((guardian, index) => [guardian, {
  primary: { channel: "telegram" as const, destination: `primary-${index}` },
  additional: [{ channel: "discord" as const, destination: `extra-${index}` }],
}]));

function approve(entries: unknown[] = [entry]): ExpectationConfig {
  const content = stringify(entries);
  writeFileSync(join(watcherDirectory(), "expectations.yaml"), content);
  return {
    allowed_expecters: ["reviewer"],
    expectation_approval: {
      actor: "reviewer", approved_at: "900",
      sha256: createHash("sha256").update(content).digest("hex"),
    },
  };
}

let config: ExpectationConfig;
function poll(hash: string | null = sha256) {
  return pollFixture(guard, { kind: "fixture", read, firstIndex: start }, {
    clock: { now: () => now * 1000 }, routes, store, matches: loadExpectations(config),
    hashFor: () => hash ? { buffer: b, sha256: hash } : undefined,
  });
}

async function drain() {
  const sent: string[] = [];
  const send = async (to: string, message: string) => { sent.push(to + " " + message); };
  await dispatch(store, { telegram: send, discord: send }, () => now * 1000);
  return sent;
}

beforeEach(async () => {
  rows.clear();
  read.mockClear();
  guard = { ...base };
  now = 1200;
  mkdirSync(watcherDirectory(), { recursive: true });
  root = mkdtempSync(join(watcherDirectory(), "test-proposals-"));
  vi.stubEnv("LOCAL_DIR", root);
  store = new WatcherStore();
  config = approve();
  expect(await poll()).toEqual([]);
});

afterEach(() => {
  store.close();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true });
});

it("AC17 checks u64 LE, signed i64 bounds, epoch, bitmap and explicit fixture index", async () => {
  expect(indexSeed(0x0102030405060708n).toString("hex")).toBe("0807060504030201");
  expect(() => indexSeed(-1n)).toThrow();
  expect(() => indexSeed(2n ** 64n)).toThrow();
  expect(() => validateGuard({ ...guard, mode_epoch: 2 ** 32 })).toThrow();
  expect(() => validateProposal(proposal(start, { approvals: 4 }), guard, start)).toThrow();
  expect(() => validateProposal(proposal(start, { eta: 2n ** 63n }), guard, start)).toThrow();
  const exact = proposal(start, { created_at: -(2n ** 63n), eta: 2n ** 63n - 1n });
  rows.set(start, exact);
  guard.proposal_count++;
  await poll();
  expect(String(store.snapshot(a, "guard-fixture"))).toContain("9223372036854775807");
  expect(String(store.snapshot(a, "guard-fixture"))).toContain("-9223372036854775808");
  expect(read).toHaveBeenCalledWith([start]);
});

it("AC2 AC18 E1 match reaches every primary, E2 stays warning and E3 counts new bits", async () => {
  guard.proposal_count = 2n;
  rows.set(start, proposal());
  rows.set(start + 1n, proposal(start + 1n, { by_guardian: true, proposer: b }));
  expect(await poll()).toEqual(["E1", "E2"]);
  const sent = await drain();
  expect(sent).toHaveLength(4);
  for (const guardian of [0, 1]) {
    expect(sent.some((text) => text.startsWith(`primary-${guardian} [Thông tin] E1`) && text.includes("Hash: Khớp"))).toBe(true);
    expect(sent.some((text) => text.startsWith(`primary-${guardian} [Cảnh báo] E2`))).toBe(true);
  }
  rows.set(start, proposal(start, { approvals: 2 }));
  expect(await poll()).toEqual(["E3"]);
  expect(await poll()).toEqual([]);
  rows.set(start, proposal(start, { approvals: 3 }));
  expect(await poll()).toEqual(["E3"]);
  expect(await drain()).toHaveLength(4);
});

it("AC18 refreshes initial Pending without calling it a new proposal and catches a multi-batch jump", async () => {
  const other = { ...guard, address: b, proposal_count: 1n };
  const pending = proposal(start, { guard: b });
  const source = { kind: "fixture" as const, firstIndex: start, read, initialPending: [pending] };
  const context = { clock: { now: () => now * 1000 }, routes, store, matches: loadExpectations(config) };
  rows.set(start, pending);
  expect(await pollFixture(other, source, context)).toEqual([]);
  expect(read).toHaveBeenCalledWith([start]);
  read.mockClear();
  other.proposal_count += 100n;
  rows.set(start, { ...pending, status: 2 });
  rows.set(start + 100n, proposal(start + 100n, { guard: b, status: 1, executed_at: 1100n }));
  expect(await pollFixture(other, source, context)).toEqual(["E4", "E1", "E5"]);
  expect(read.mock.calls.map(([indices]) => indices.length)).toEqual([100, 1]);
  expect(read.mock.calls[1][0]).toEqual([start + 100n]);
});

it("AC18 E4 requires explicit cancellation after missing rows and RPC failure", async () => {
  guard.proposal_count = 3n;
  rows.set(start, proposal());
  rows.set(start + 2n, proposal(start + 2n));
  expect(await poll()).toEqual(["E1", "E1"]);
  rows.delete(start);
  read.mockRejectedValueOnce(new Error("RPC unavailable"));
  await expect(poll()).rejects.toThrow("RPC unavailable");
  rows.set(start + 1n, proposal(start + 1n));
  expect(await poll()).toEqual(["E1"]);
  expect(await poll()).toEqual([]);
  rows.set(start, proposal(start, { status: 2 }));
  expect(await poll()).toEqual(["E4"]);
  expect(await poll()).toEqual([]);
  expect(read.mock.calls.at(-1)?.[0]).toEqual([start + 1n, start + 2n]);
});

it.each([
  [false, false, false, "E5", "Khẩn cấp"],
  [false, true, false, "E5", "Thông tin"],
  [true, false, true, "E6", "Cảnh báo"],
  [true, true, false, "E6", "Khẩn cấp"],
] as const)("AC18 fast=%s ack=%s matched=%s emits only %s at %s", async (fast, ack, matched, event, level) => {
  guard.proposal_count++;
  rows.set(start, proposal());
  await poll();
  await drain();
  if (ack) store.acknowledge(a, String(start), "actor", now * 1000);
  rows.set(start, proposal(start, { status: 1, executed_at: 1200n, fast_track: fast }));
  expect(await poll(matched ? sha256 : null)).toEqual([event]);
  const saved = JSON.parse(String(store.snapshot(a, "guard-fixture")));
  expect(saved.completed).toMatchObject([{ fast_track: fast, executed_at: { bigint: "1200" } }]);
  expect(await poll()).toEqual([]);
  const sent = await drain();
  expect(sent.length).toBeGreaterThan(0);
  expect(sent.every((text) => text.includes(`[${level}] ${event}`))).toBe(true);
});

it("AC23 E3 turns urgent when an operator upgrade is one vote from the fast track", async () => {
  const third = operator;
  guard = { ...guard, guardians: [a, b, third], guardian_count: 3, fast_track_threshold: 2 };
  expect(await poll()).toEqual(["E9"]);
  await drain();
  const upgrade = (index: bigint, patch: Partial<Proposal>) => rows.set(index, proposal(index, patch));
  const swap = { action: { name: "SetProgramAuthority", params: { program: a, new_authority: b } } };
  guard.proposal_count = 4n;
  upgrade(start, {});
  upgrade(start + 1n, swap); // chỉ UpgradeProgram dùng ngưỡng thấp hơn
  upgrade(start + 2n, { by_guardian: true, proposer: b, approvals: 2 }); // đề xuất của guardian không có đường nhanh
  upgrade(start + 3n, { approvals: 1 }); // lần đầu thấy đã có phiếu
  expect(await poll(null)).toEqual(["E1", "E1", "E2", "E1", "E3"]);
  const seen = (await drain()).filter((text) => text.includes(" E3 "));
  expect(seen).toHaveLength(4);
  expect(seen.every((text) => text.includes("[Khẩn cấp] E3") && text.includes("chỉ còn thiếu 1 phiếu"))).toBe(true);

  upgrade(start, { approvals: 1 });
  upgrade(start + 1n, { ...swap, approvals: 1 });
  expect(await poll(null)).toEqual(["E3", "E3"]);
  let sent = await drain();
  expect(sent.filter((text) => text.includes("[Khẩn cấp] E3"))).toHaveLength(4);
  expect(sent.filter((text) => text.includes("[Thông tin] E3") && !text.includes("Đường nhanh"))).toHaveLength(2);

  // Đủ phiếu, khớp khai báo: khai báo chỉ hạ một mức, vẫn báo.
  upgrade(start, { approvals: 3 });
  expect(await poll()).toEqual(["E3"]);
  sent = await drain();
  expect(sent).toHaveLength(2);
  expect(sent.every((text) => text.includes("[Cảnh báo] E3") && text.includes("đã đủ phiếu"))).toBe(true);
  expect(await poll()).toEqual([]);
});

it("AC23 counts missing upgrade votes like the program", () => {
  const g: Guard = { ...base, guardians: [a, b, operator], guardian_count: 3, fast_track_threshold: 0 };
  const missing = (patch: Partial<Proposal>, on: Partial<Guard> = {}, at = 1200n) =>
    upgradeVotesMissing({ ...g, ...on }, proposal(start, patch), at);
  expect(missing({ approvals: 5 })).toBe(1); // 0 = mọi guardian
  expect(missing({ approvals: 5 }, { fast_track_threshold: 2 })).toBe(0);
  expect(missing({ approvals: 7 }, { fast_track_threshold: 2 })).toBe(0);
  expect(missing({ approvals: 1 }, { guardians: [a], guardian_count: 1, guardian_threshold: 1 })).toBeNull();
  expect(missing({ approvals: 1 }, { mode: 1 })).toBeNull();
  expect(missing({ approvals: 1 }, { mode_epoch: 2 })).toBeNull();
  expect(missing({ approvals: 1, status: 2 })).toBeNull();
  expect(missing({ approvals: 1 }, {}, 100000n)).toBeNull(); // tới eta thì ai cũng thực thi được
  for (const [threshold, fast] of [[1, 1], [3, 2], [2, 4]]) {
    expect(() => validateGuard({ ...g, guardian_threshold: threshold, fast_track_threshold: fast })).toThrow();
  }
  for (const fast of [0, 2, 3]) expect(() => validateGuard({ ...g, fast_track_threshold: fast })).not.toThrow();
});

it("AC18 E7 E8 E9 track epochs, guardian order and config without synthesizing E4 or E10", async () => {
  guard.proposal_count++;
  rows.set(start, proposal());
  await poll();
  await drain();
  guard.mode_epoch++;
  guard.mode = 1;
  now = 99000;
  expect(await poll()).toEqual(["E7"]);
  expect(await drain()).toHaveLength(4);
  guard.mode_epoch++;
  guard.mode = 0;
  expect(await poll()).toEqual(["E8"]);
  guard = { ...guard, guardians: [b, a], mode_epoch: 4 };
  expect(await poll()).toEqual(["E9"]);
  guard.guardian_threshold = 1;
  expect(await poll()).toEqual(["E9"]);
  guard.operator_delay++;
  expect(await poll()).toEqual(["E9"]);
  guard.fast_track_threshold = 2;
  expect(await poll()).toEqual(["E9"]);
  expect(await poll()).toEqual([]);
});

it("AC18 E10 evaluates the clock even with unchanged snapshot and suppresses acked proposals", async () => {
  guard.proposal_count = 2n;
  rows.set(start, proposal());
  rows.set(start + 1n, proposal(start + 1n));
  await poll();
  await drain();
  store.acknowledge(a, String(start + 1n), "actor", 0);
  now = 100000 - 43200;
  expect(await poll()).toEqual([]);
  now++;
  expect(await poll()).toEqual(["E10"]);
  store.close();
  store = new WatcherStore();
  expect(await poll()).toEqual([]);
  now = 100000 - 3600;
  expect(await poll()).toEqual([]);
  now++;
  expect(await poll()).toEqual(["E10"]);
  expect(await poll()).toEqual([]);
  const sent = await drain();
  expect(sent.filter((text) => text.endsWith("12h"))).toHaveLength(4);
  expect(sent.filter((text) => text.endsWith("1h"))).toHaveLength(4);
});

it.each([null, "b".repeat(64)])("AC3 E1 stays warning for missing or different hash %s", async (hash) => {
  guard.proposal_count++;
  rows.set(start, proposal());
  expect(await poll(hash)).toEqual(["E1"]);
  const sent = await drain();
  expect(sent).toHaveLength(2);
  expect(sent.every((text) => text.includes("[Cảnh báo] E1"))).toBe(true);
});

it("AC19 rejects forged authors, invalid digest, expired approvals and incomplete or extra parameters", () => {
  const match = (trusted: ExpectationConfig) => loadExpectations(trusted)(proposal(), 1200n, { buffer: b, sha256 });
  expect(match(config)).toBe(true);
  expect(match({ ...config, allowed_expecters: ["other"] })).toBe(false);
  expect(match({} as ExpectationConfig)).toBe(false);
  expect(loadExpectations(config)(proposal(), 1200n, { buffer: a, sha256 })).toBe(false);
  const invalid = [
    { ...entry, actor: "reviewer" }, { ...entry, guard: b }, { ...entry, valid_until: 1200 },
    { ...entry, valid_until: 605701 }, { ...entry, sha256: undefined }, { ...entry, reason: "" },
    { ...entry, action: "Other" }, { ...entry, params: { program: a, buffer: b } },
    { ...entry, params: { ...params, spill: a } }, { ...entry, params: { ...params, extra: true } },
  ];
  for (const item of invalid) expect(match(approve([item]))).toBe(false);
  const trusted = approve();
  expect(match({ ...trusted, expectation_approval: { ...trusted.expectation_approval, approved_at: "1001" } })).toBe(false);
  writeFileSync(join(watcherDirectory(), "expectations.yaml"), stringify([{ ...entry, reason: "changed" }]));
  expect(match(trusted)).toBe(false);
});

const fixtureClock = { now: () => now * 1000, sleep: async (ms: number) => { now += ms / 1000; } };
const sent: string[] = [];
const send = async (to: string, message: string) => { sent.push(to + " " + message); };

function job(current: Guard, userId = "alice"): WatchJob {
  return {
    ...guardRouting({
      address: current.address, name: "Quỹ thử nghiệm",
      guardians: current.guardians.map((guardian, i) => ({
        address: guardian, primary: { channel: "telegram", destination: `primary-${i}` },
        additional: [{ channel: "discord", destination: `extra-${i}` }],
        identities: [{ channel: "telegram", userId: i === 0 ? userId : "backup" }],
      })),
    }),
    readGuard: async () => current,
    source: { kind: "fixture", firstIndex: start, read },
    matches: () => false,
    hashFor: () => ({ buffer: b, expectedSha256: sha256, sha256: "b".repeat(64) }),
  };
}

function options(jobs: WatchJob[]) {
  return { jobs, store, clock: fixtureClock, senders: { telegram: send, discord: send } };
}

async function cycle(...jobs: WatchJob[]) {
  sent.length = 0;
  expect(await runCycle(options(jobs))).toEqual({ failures: [], failedDeliveries: 0 });
  return [...sent];
}

function addProposal(patch: Partial<Proposal> = {}) {
  guard.proposal_count = 1n;
  rows.set(start, proposal(start, patch));
  return job(guard);
}

it("AC20 displays VN and UTC, action, proposer, hash comparison and labeled demo or configured Console", async () => {
  now = Date.UTC(2026, 0, 1) / 1000;
  const watch = addProposal({ eta: BigInt(now + 86400) });
  const messages = await cycle(watch);
  expect(messages).toHaveLength(2);
  for (const part of ["Quỹ thử nghiệm", "E1", a, operator, "UpgradeProgram", "07:00:00",
    "2026-01-02 00:00:00 UTC", "Hash: Không khớp", "Explorer: https://explorer.solana.com/",
    "Console (demo)", `/ack ${start} ${a}`]) expect(messages[0]).toContain(part);
  watch.config.console_url = "https://example.invalid/{guard}?proposal={index}";
  watch.hashFor = () => ({ buffer: b, sha256, expectedSha256: sha256 });
  now += 3600;
  const [reminder] = await cycle(watch);
  expect(reminder).toContain(`Console: https://example.invalid/${a}?proposal=${start}`);
  expect(reminder).toContain("Hash: Khớp");
});

it.each([true, false])("AC4 AC7 follows first successful delivery for E2=%s and survives restart", async (by_guardian) => {
  const watch = addProposal({ by_guardian });
  const failed = async () => { throw new Error("offline"); };
  const outcome = await runCycle({ ...options([watch]), senders: { telegram: failed, discord: failed } });
  expect(outcome.failedDeliveries).toBe(2);
  now += 300;
  expect(await cycle(watch)).toHaveLength(2);
  const first = now;
  now = first + 3599;
  expect(await cycle(watch)).toEqual([]);
  now++;
  expect((await cycle(watch)).map((text) => text.endsWith("after-1h"))).toEqual([true, true]);
  store.close();
  store = new WatcherStore();
  expect(await cycle(watch)).toEqual([]);
  now = first + 21599;
  expect(await cycle(watch)).toEqual([]);
  now++;
  expect((await cycle(watch)).map((text) => text.endsWith("after-6h"))).toEqual([true, true]);
  now = 100001;
  expect(await cycle(watch)).toEqual([]);
});

it("AC4 coalesces a jump to six hours and prioritizes an overlapping E10", async () => {
  const watch = addProposal({ eta: BigInt(now + 21600 + 43199) });
  await cycle(watch);
  now += 21600;
  const messages = await cycle(watch);
  expect(messages).toHaveLength(4);
  expect(messages.every((text) => text.includes("E10") && text.endsWith("12h"))).toBe(true);
  expect(await cycle(watch)).toEqual([]);
  now += 43200;
  expect(await cycle(watch)).toEqual([]);
});

it("AC4 skips obsolete relative reminders and does not remind matched E1 at +1h", async () => {
  const watch = addProposal();
  guard.proposal_count++;
  rows.set(start + 1n, proposal(start + 1n));
  watch.matches = (p) => p.index !== start;
  expect(await cycle(watch)).toHaveLength(4);
  now += 22000;
  const latest = await cycle(watch);
  expect(latest).toHaveLength(2);
  expect(latest.every((text) => text.endsWith("after-6h") && text.includes(String(start)))).toBe(true);
});

it.each([1, 2] as const)("AC4 stops reminders on terminal status %s and drops failed retries", async (status) => {
  const watch = addProposal();
  await cycle(watch);
  now += 3600;
  await pollFixture(guard, watch.source, { ...watch, store, clock: fixtureClock });
  rows.set(start, proposal(start, { status, executed_at: status === 1 ? BigInt(now) : 0n }));
  const messages = await cycle(watch);
  expect(messages.length).toBeGreaterThan(0);
  expect(messages.every((text) => text.includes(status === 1 ? "E5" : "E4"))).toBe(true);
  now += 21600;
  expect(await cycle(watch)).toEqual([]);
});

it("AC4 AC5 AC7 scopes ack by Guard and authenticated channel, preserves lockdown and other events", async () => {
  const first = addProposal();
  const secondGuard = { ...base, address: b };
  const second = job(secondGuard, "bob");
  second.source = { ...second.source, read: async () => new Map([[start, proposal(start, { guard: b })]]) };
  await cycle(first, second);
  secondGuard.proposal_count++;
  await cycle(first, second);
  const command = (userId: string, target = "", channel: "telegram" | "discord" = "telegram") =>
    handleAck({ userId, channel, text: `/ack ${start} ${target}` }, [first, second], store, fixtureClock);
  expect(command("alice")).toContain("<Guard>");
  expect(command("unknown", a)).toContain("Không có quyền");
  expect(command("alice", b)).toContain("Không có quyền");
  expect(command("alice", a, "discord")).toContain("Không có quyền");
  expect(command("alice", operator)).toContain("Không có đề xuất");
  expect(command("alice", a)).toBe("Đã xem");
  store.close();
  store = new WatcherStore();
  expect(command("alice", a)).toBe("Đã xác nhận trước đó");
  now += 3600;
  const messages = await cycle(first, second);
  expect(messages).toHaveLength(2);
  expect(messages.every((text) => text.includes(`Guard ${b}`))).toBe(true);
  guard.mode = 1;
  guard.mode_epoch++;
  const lockdown = await cycle(first, second);
  expect(lockdown).toHaveLength(4);
  expect(lockdown.every((text) => text.includes("[Khẩn cấp] E7"))).toBe(true);
  expect(lockdown.map((text) => text.split(" ")[0]).sort()).toEqual(["extra-0", "extra-1", "primary-0", "primary-1"]);
});

it("AC4 queued reminder expires at ETA even if RPC fails on restart", async () => {
  const watch = addProposal();
  await cycle(watch);
  now += 3600;
  await pollFixture(guard, watch.source, { ...watch, store, clock: fixtureClock });
  store.close();
  store = new WatcherStore();
  now = 100000;
  watch.readGuard = async () => { throw new Error("offline"); };
  sent.length = 0;
  expect((await runCycle(options([watch]))).failures).toEqual([a]);
  expect(sent).toEqual([]);
});

it("AC4 valid short ack cancels queued reminders but leaves E3", async () => {
  const watch = addProposal();
  await cycle(watch);
  now += 3600;
  await pollFixture(guard, watch.source, { ...watch, store, clock: fixtureClock });
  expect(handleAck({ channel: "telegram", userId: "alice", text: `/ack ${start}` },
    [watch], store, fixtureClock)).toBe("Đã xem");
  rows.set(start, proposal(start, { approvals: 1 }));
  const messages = await cycle(watch);
  // Guard 2 guardian: phiếu đầu tiên đã còn thiếu một phiếu là nâng cấp ngay, nên E3 khẩn cấp dù đã ack (AC23).
  expect(messages).toHaveLength(4);
  expect(messages.every((text) => text.includes("[Khẩn cấp] E3"))).toBe(true);
  now = 99000;
  expect(await cycle(watch)).toEqual([]);
});

it("AC4 AC5 AC7 loop with metered fake RPC sends anomaly, reminder, lockdown and stops after restart", async () => {
  const watch = addProposal();
  const stop = new AbortController();
  let tick = 0;
  const clock = {
    now: fixtureClock.now,
    sleep: async (ms: number) => {
      now += ms / 1000;
      tick++;
      if (tick === 2) {
        guard.mode = 1;
        guard.mode_epoch++;
      }
      if (tick === 3) stop.abort();
    },
  };
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const { method, params } = JSON.parse(Buffer.concat(chunks).toString());
    if (method !== "getMultipleAccounts" || params[0][0] !== a) response.statusCode = 400;
    response.end(JSON.stringify({ mode: guard.mode, mode_epoch: guard.mode_epoch }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const info = server.address();
  if (!info || typeof info === "string") throw new Error("Missing port");
  const createRpc = () => new MeteredRpc<Guard>({
    credit_budget_monthly: 100, prices: { getMultipleAccounts: 1 }, timeout_ms: 2000, retries: 0, backoff_ms: 1,
  }, store, () => 0, async (keys, signal) => {
    const response = await fetch(`http://127.0.0.1:${info.port}`, {
      method: "POST", signal, redirect: "error",
      body: JSON.stringify({ method: "getMultipleAccounts", params: [keys] }),
    });
    if (!response.ok) throw new Error("Invalid fixture request");
    return [{ ...base, proposal_count: 1n, ...await response.json() }];
  }, clock);
  let rpc = createRpc();
  watch.readGuard = async () => (await rpc.getMultipleAccounts([a]))[0];
  sent.length = 0;
  try {
    await runLoop({ ...options([watch]), clock }, 3600000, stop.signal);
    expect(store.usage("1970-01").local).toBe(3);
    store.close();
    store = new WatcherStore();
    rpc = createRpc();
    expect(await runCycle({ ...options([watch]), clock })).toEqual({ failures: [], failedDeliveries: 0 });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  expect(sent.map((text) => text.match(/\bE\d+\b/)?.[0])).toEqual(["E1", "E1", "E1", "E1", "E7", "E7", "E7", "E7"]);
  expect(sent[2]).toContain("after-1h");
  expect(store.usage("1970-01").local).toBe(4);
});

it.each([true, false])("P0.1 AC5 AC18 route restored before unlock=%s keeps observed lockdown", async (early) => {
  const watch = addProposal();
  await cycle(watch);
  now += 3600;
  await pollFixture(guard, watch.source, { ...watch, store, clock: fixtureClock });
  guard = { ...guard, guardians: [operator, b], operator: a, mode: 1, mode_epoch: 2 };
  watch.readGuard = async () => guard;
  const result = await runCycle(options([watch]));
  expect(result.failedDeliveries).toBe(0);
  expect(sent.filter(x => x.includes(" E7 ")).map(x => x.split(" ")[0]).sort()).toEqual(["extra-1", "primary-1"]);
  expect(sent.some(x => x.includes("after-1h"))).toBe(false);
  store.close();
  store = new WatcherStore();
  const restoreRoute = () => { watch.routes = job(guard).routes; };
  if (early) {
    restoreRoute();
    expect(await cycle(watch)).toEqual([]);
  }
  guard.mode = 0;
  guard.mode_epoch++;
  sent.length = 0;
  await runCycle(options([watch]));
  expect(sent.filter(x => x.includes(" E8 "))).toHaveLength(early ? 2 : 1);
  restoreRoute();
  expect(await cycle(watch)).toEqual([]);
  expect(String(store.snapshot(a, "blocked:epoch:2:E7:initial:" + operator))).toContain("E7");
});

it("P0.2 AC4 removed guardian cannot ACK when no new route exists", async () => {
  const watch = addProposal();
  await cycle(watch);
  guard.guardians = [operator];
  guard.guardian_count = guard.guardian_threshold = 1;
  guard.mode_epoch++;
  guard.mode = 1;
  sent.length = 0;
  await runCycle(options([watch]));
  expect(handleAck({ userId: "alice", channel: "telegram", text: "/ack " + start },
    [watch], store, fixtureClock)).not.toBe("Đã xem");
  expect(store.acknowledged(a, String(start))).toBe(false);
  expect(sent).toEqual([]);
  expect(String(store.snapshot(a, "blocked:epoch:2:E7:initial:" + operator))).toContain("E7");
});

it("P0.1 AC18 saves E7 despite proposal outage and catches up exactly once", async () => {
  const watch = addProposal({ mode_epoch: 2 });
  guard.mode = 1;
  guard.mode_epoch++;
  read.mockRejectedValueOnce(new Error("proposal"));
  sent.length = 0;
  expect((await runCycle(options([watch]))).failures).toEqual([a]);
  expect(sent.filter(x => x.includes(" E7 "))).toHaveLength(4);
  store.close();
  store = new WatcherStore();
  expect((await cycle(watch)).filter(x => x.includes(" E1 "))).toHaveLength(2);
  expect(await cycle(watch)).toEqual([]);
});

it("P0.2 AC4 rejects an ACK racing a snapshot change", async () => {
  const watch = addProposal();
  await cycle(watch);
  const race = { now: () => {
    store.save(a, "guard-fixture", "{}", []);
    return now * 1000;
  } };
  expect(handleAck({ userId: "alice", channel: "telegram", text: "/ack " + start },
    [watch], store, race)).not.toBe("Đã xem");
  expect(store.acknowledged(a, String(start))).toBe(false);
});

it("P0.2 AC4 current guardian may ACK a current pending despite another missing route", async () => {
  const watch = addProposal({ mode_epoch: 2 });
  guard.guardians = [operator, b];
  guard.operator = a;
  guard.mode_epoch = 2;
  const result = await runCycle(options([watch]));
  expect(result).toMatchObject({ blocked: 2, failures: [] });
  const ack = (userId: string) => handleAck({ userId, channel: "telegram", text: "/ack " + start },
    [watch], store, fixtureClock);
  expect(ack("alice")).toContain("Không có quyền");
  expect(ack("primary-1")).toContain("Không có quyền");
  expect(ack("backup")).toBe("Đã xem");
});

it("P0.2 AC4 failed observations suspend ACK through restart and recover", async () => {
  const watch = addProposal();
  await cycle(watch);
  const ack = () => handleAck({ userId: "alice", channel: "telegram", text: "/ack " + start },
    [watch], store, fixtureClock);
  watch.readGuard = async () => { throw Error("offline"); };
  await runCycle(options([watch]));
  store.close();
  store = new WatcherStore();
  expect(ack()).toContain("Không có quyền");
  watch.readGuard = async () => guard;
  await cycle(watch);
  expect(ack()).toBe("Đã xem");
});

it("P0.1 AC13 quarantines failed retries to revoked destinations", async () => {
  const watch = addProposal();
  const reject = async () => { throw Error("channel"); };
  await runCycle({ ...options([watch]), senders: { telegram: reject, discord: reject } });
  guard.guardians = [b];
  guard.guardian_count = guard.guardian_threshold = 1;
  guard.mode_epoch++;
  const messages = await cycle(watch);
  expect(messages.some(x => x.startsWith("primary-0"))).toBe(false);
  expect(messages.some(x => x.startsWith("primary-1") && x.includes(" E1 "))).toBe(true);
});

it.each([[1199, true], [1200, false], [1201, false]] as const)(
  "P0.5 AC19 approval=%i before creation=1200 matched=%s through E1 and E2", async (at, expected) => {
    const trusted = approve([{ ...entry, valid_until: 3000 }]);
    trusted.expectation_approval.approved_at = String(at);
    const match = loadExpectations(trusted);
    const p = proposal(start, { created_at: 1200n });
    const evidence = { buffer: b, sha256 };
    expect(match(p, 3000n, evidence)).toBe(false);
    expect(match(p, 1199n, evidence)).toBe(false);
    expect(match(p, 1500n, { buffer: b, sha256: "f".repeat(64) })).toBe(false);
    expect(loadExpectations({ allowed_expecters: ["reviewer"] })(p, 1500n, evidence)).toBe(false);
    const watch = addProposal(p);
    watch.matches = match;
    watch.hashFor = () => evidence;
    guard.proposal_count++;
    rows.set(start + 1n, proposal(start + 1n, { created_at: 1200n, by_guardian: true, proposer: b }));
    now = 1500;
    const messages = await cycle(watch);
    expect(messages.filter(x => x.includes("[Cảnh báo] E2"))).toHaveLength(2);
    expect(messages.filter(x => x.includes(expected ? "[Thông tin] E1" : "[Cảnh báo] E1"))).toHaveLength(2);
    expect(match(p, 1500n, evidence)).toBe(expected);
  });

it("P0.3 AC8 runCycle tracks exhausted RPC per resource across restart, recovery and quota", async () => {
  const clock = { now: () => tick, sleep: async () => {} };
  let tick = 0;
  const fault = new Map<string, string>();
  const monitored = (id: string, current: Guard) => ({
    ...job(current), health: { resource: id, operator: { channel: "discord" as const, destination: "ops" } },
    readGuard: async () => {
      const rpc = new MeteredRpc<Guard>({
        credit_budget_monthly: 1000, prices: { getMultipleAccounts: 1 }, retries: 1, timeout_ms: 1000, backoff_ms: 1,
      }, store, () => fault.get(id) === "limit" ? 800 : 0, async () => {
        if (fault.get(id) === "quota") throw new RpcQuota();
        if (fault.get(id) === "down") throw Error("transport");
        return [current];
      }, clock);
      return (await rpc.getMultipleAccounts([current.address]))[0];
    },
  });
  const first = monitored("one", guard);
  const other = monitored("two", { ...guard, address: b });
  async function check(ms: number, count: number) {
    tick = ms;
    sent.length = 0;
    await runCycle({ ...options([first, other]), clock });
    expect(sent.filter(x => x.startsWith("ops ") && x.includes(" E13 "))).toHaveLength(count);
    expect(sent).toHaveLength(count);
  }
  fault.set("one", "down");
  await check(0, 0);
  await check(899999, 0);
  await check(900000, 0);
  store.close();
  store = new WatcherStore();
  fault.set("two", "down");
  await check(900001, 1);
  store.close();
  store = new WatcherStore();
  await check(900002, 0);
  fault.clear();
  await check(900003, 0);
  fault.set("one", "down");
  await check(900004, 0);
  await check(1800005, 1);
  fault.set("one", "quota");
  await check(1800006, 0);
  fault.set("one", "down");
  await check(2800007, 0);
  fault.set("one", "limit");
  await check(3800008, 0);
  fault.set("one", "down");
  await check(4800009, 0);
});

it("AC17 AC18 active guardian order, unused slots, operator and guardian delay", async () => {
  expect(() => validateGuard({ ...base, guardians: [a, b, operator] })).toThrow();
  expect(() => validateGuard({ ...base, guardians: [a, a] })).toThrow();
  expect(() => validateProposal(proposal(start, { approvals: 4 }), base, start)).toThrow();
  guard.guardian_delay++;
  expect(await poll()).toEqual(["E9"]);
  guard.operator = a;
  expect(await poll()).toEqual(["E9"]);
  guard.operator = operator;
  expect(await poll()).toEqual(["E9"]);
  expect(await drain()).toHaveLength(6);
  rows.set(start, proposal(start, { status: 2 }));
  guard.proposal_count++;
  expect(await poll()).toEqual(["E1", "E4"]);
  expect(await poll()).toEqual([]);
});
