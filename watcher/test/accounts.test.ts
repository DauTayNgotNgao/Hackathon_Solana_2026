import { createServer } from "node:http";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { address, getAddressEncoder, type Address } from "@solana/kit";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { TOKEN_2022_PROGRAM_ADDRESS } from "@solana-program/token-2022";
import { afterEach, expect, it } from "vitest";
import { watcherDirectory } from "../src/config.js";
import { decodeBuffer, decodeMint, decodeProgramData, loaderV3, type Account } from "../src/decode.js";
import { executableHash } from "../src/hash.js";
import { AccountMonitor, type Dependency, type Execution, type Watch } from "../src/monitor.js";
import { MeteredRpc, RpcQuota, type AccountTransport } from "../src/rpc.js";
import { dispatch, WatcherStore } from "../src/store.js";

const guard = address("11111111111111111111111111111111");
const expected = TOKEN_PROGRAM_ADDRESS;
const target = TOKEN_2022_PROGRAM_ADDRESS;
const key = getAddressEncoder().encode(expected);

function loader(tag: number, slot = 1n, present = true) {
  const data = Buffer.alloc(tag === 3 ? 45 : 37);
  data.writeUInt32LE(tag);
  if (tag === 3) data.writeBigUInt64LE(slot, 4);
  data[data.length - 33] = Number(present);
  data.set(key, data.length - 32);
  return { owner: loaderV3, data };
}

function mint(extended = false) {
  const data = Buffer.alloc(extended ? 202 : 82);
  data.writeUInt32LE(1);
  data.set(key, 4);
  data.writeBigUInt64LE(2n ** 63n, 36);
  data[44] = 6;
  data[45] = 1;
  if (extended) {
    data[165] = 1;
    data.writeUInt16LE(12, 166);
    data.writeUInt16LE(32, 168);
    data.set(key, 170);
  }
  return { owner: extended ? target : expected, data };
}

it("AC15 reads exact loader slices, u64 and None with stale authority bytes", () => {
  expect(decodeProgramData(loader(3, 2n ** 63n))).toMatchObject({ slot: 2n ** 63n, authority: expected });
  expect(decodeProgramData(loader(3, 1n, false)).authority).toBeNull();
  expect(decodeBuffer(loader(1, 1n, false)).authority).toBeNull();
  expect(decodeBuffer(loader(1)).authority).toBe(expected);
});

it("AC15 rejects wrong loader owner, tag, option and length", () => {
  for (const tag of [1, 3]) {
    const decode = tag === 3 ? decodeProgramData : decodeBuffer;
    const account = loader(tag);
    expect(() => decode({ ...account, owner: expected })).toThrow();
    expect(() => decode({ ...account, data: account.data.subarray(1) })).toThrow();
    account.data[account.data.length - 33] = 2;
    expect(() => decode(account)).toThrow();
    account.data.fill(0);
    expect(() => decode(account)).toThrow();
  }
});

it("AC15 hashes the same payload after 37 or 45 bytes and strips only trailing zeros", () => {
  const hash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  for (const tag of [1, 3]) {
    const source = loader(tag);
    source.data = Buffer.concat([source.data, Buffer.from("abc"), Buffer.alloc(15)]);
    const { payload } = tag === 1 ? decodeBuffer(source) : decodeProgramData(source);
    expect(payload.length).toBe(18);
    expect(executableHash(payload)).toBe(hash);
  }
  expect(executableHash(Buffer.from("abc"))).toBe(hash);
  expect(executableHash(Buffer.from("a\0bc"))).not.toBe(hash);
  expect(() => executableHash(Buffer.alloc(10))).toThrow();
});

it("AC15 validates SPL and Token-2022 base mints and extended permanent delegate", () => {
  const base = mint();
  expect(decodeMint(base)).toEqual({ supply: 2n ** 63n, decimals: 6, mint: expected, freeze: null, permanent_delegate: null, extensions: {} });
  expect(decodeMint({ ...base, owner: target }).mint).toBe(expected);
  base.data[0] = 0;
  base.data[46] = 1;
  base.data.set(key, 50);
  expect(decodeMint(base)).toMatchObject({ mint: null, freeze: expected });
  expect(decodeMint(mint(true)).permanent_delegate).toBe(expected);
});

it("AC15 reads every extension authority the Guard can hold, including kinds the library does not know", () => {
  const with_ = (kind: number, value: Uint8Array) => {
    const data = Buffer.alloc(170 + value.length);
    mint(true).data.copy(data, 0, 0, 166);
    data.writeUInt16LE(kind, 166);
    data.writeUInt16LE(value.length, 168);
    data.set(value, 170);
    return { owner: target, data };
  };
  const text = Buffer.alloc(16); // name, symbol, uri rỗng và additional_metadata rỗng
  for (const [kind, size, role] of [[26, 33, "pause"], [28, 32, "permissioned_burn"], [21, 80, "token_group"]] as const) {
    const value = Buffer.alloc(size);
    value.set(key);
    expect(decodeMint(with_(kind, value)).extensions).toEqual({ [role]: expected });
    expect(decodeMint(with_(kind, Buffer.alloc(size))).extensions).toEqual({ [role]: null });
    expect(() => decodeMint(with_(kind, value.subarray(1)))).toThrow();
  }
  expect(decodeMint(with_(19, Buffer.concat([Buffer.from(key), Buffer.from(key), text]))).extensions).toEqual({ token_metadata: expected });
});

it("AC15 rejects account types, size, uninitialized mints, COption and malformed TLV", () => {
  expect(() => decodeMint(loader(3))).toThrow();
  expect(() => decodeMint({ ...mint(), owner: guard })).toThrow();
  expect(() => decodeMint({ ...mint(true), owner: expected })).toThrow();
  for (const size of [81, 83, 165, 201, 355]) {
    const data = Buffer.alloc(size);
    mint(true).data.copy(data);
    expect(() => decodeMint({ owner: target, data })).toThrow();
  }
  for (const [offset, value] of [[0, 2], [46, 3], [45, 0], [45, 2], [82, 1], [165, 2], [168, 31], [166, 2]]) {
    const account = mint(true);
    account.data[offset] = value;
    expect(() => decodeMint(account)).toThrow();
  }
});

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

async function loopback() {
  const state = { now: 0, http: 200, others: 0, calls: 0, account: loader(3) as Account };
  const server = createServer(async (request, response) => {
    state.calls++;
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const { method, params } = JSON.parse(Buffer.concat(chunks).toString());
    const [keys, options] = params;
    const { owner, data } = state.account;
    const valid = method === "getMultipleAccounts" && keys.length === 1 &&
      (owner === loaderV3 ? keys[0] === guard && options.dataSlice?.length === 45 &&
        options.dataSlice.offset === 0 : keys[0] === target && !options.dataSlice);
    response.writeHead(valid ? state.http : 400);
    response.end(JSON.stringify({ value: [{ owner, data: Buffer.from(data).toString("base64") }] }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const info = server.address();
  if (!info || typeof info === "string") throw new Error("Missing test port");
  const transport: AccountTransport<Account> = async (keys, signal, dataSlice) => {
    const response = await fetch(`http://127.0.0.1:${info.port}`, {
      method: "POST", signal, redirect: "error",
      body: JSON.stringify({ method: "getMultipleAccounts", params: [keys, { dataSlice }] }),
    });
    if (response.status === 429) throw new RpcQuota("Quota");
    if (!response.ok) throw new Error("HTTP failure");
    const { value } = await response.json();
    return value.map((row: { owner: Address; data: string }) => ({
      owner: address(row.owner), data: Buffer.from(row.data, "base64"),
    }));
  };
  mkdirSync(watcherDirectory(), { recursive: true });
  const dir = mkdtempSync(join(watcherDirectory(), "test-events-"));
  const store = new WatcherStore(dir);
  cleanup.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
    rmSync(dir, { recursive: true });
  });
  const clock = { now: () => state.now, sleep: async () => {} };
  const rpc = new MeteredRpc({
    credit_budget_monthly: 100, prices: { getMultipleAccounts: 1 }, retries: 0, timeout_ms: 2000, backoff_ms: 10,
  }, store, () => state.others, transport, clock);
  const monitor = new AccountMonitor(rpc, store, clock, { channel: "discord", destination: "operator" });
  async function drain() {
    const messages: string[] = [];
    const send = async (to: string, message: string) => { messages.push(to + " " + message); };
    await dispatch(store, { telegram: send, discord: send }, clock.now);
    return messages;
  }
  return { state, monitor, drain };
}

const watch: Watch = {
  role: "upgrade", guard, expected, target, programData: guard,
  contacts: [{ channel: "telegram", destination: "guardian" }],
};

it("AC6 E11 reports removed or changed authority once per transition, including mint", async () => {
  const { state, monitor, drain } = await loopback();
  await monitor.poll(watch);
  state.account = loader(3, 1n, false);
  await monitor.poll(watch);
  await monitor.poll(watch);
  state.account = loader(3);
  state.account.data.fill(0, 13);
  await monitor.poll(watch);
  state.account = mint(true);
  await monitor.poll({ ...watch, role: "freeze" });
  await monitor.poll({ ...watch, role: "permanent_delegate" });
  const messages = await drain();
  expect(messages).toHaveLength(3);
  expect(messages.every((message) => message.includes("E11") && message.startsWith("guardian"))).toBe(true);
  expect(messages[0]).toContain("None");
});

it("AC6 reevaluates the expected PDA and preserves the previous slot on decode failure", async () => {
  const { state, monitor, drain } = await loopback();
  await monitor.poll(watch);
  const changed = { ...watch, expected: guard };
  await monitor.poll(changed);
  expect(await drain()).toEqual([expect.stringContaining("E11")]);
  state.account = loader(1);
  await expect(monitor.poll(changed)).rejects.toThrow("Invalid loader account");
  expect(await drain()).toEqual([]);
  state.account = loader(3, 2n);
  await monitor.poll(changed);
  expect(await drain()).toEqual([expect.stringContaining("E12")]);
});

it("AC16 E12 matches one verified E5 or E6 UpgradeProgram for the same Guard and program, each used once", async () => {
  const { state, monitor, drain } = await loopback();
  const execution: Execution = { event: "E5", guard, target, index: 7n, verified: true, action: "UpgradeProgram" };
  expect(await monitor.poll(watch, [])).toBe("baseline");
  expect(await monitor.poll(watch, [])).toBe("unchanged");
  state.account = loader(3, 2n);
  expect(await monitor.poll(watch, [execution])).toBe("matched");
  state.account = loader(3, 3n);
  // Cùng một lần thực thi không giải thích được lần nâng cấp thứ hai; một lần E6 khác thì được.
  expect(await monitor.poll(watch, [execution, { ...execution, index: 8n, event: "E6" }])).toBe("matched");
  expect(await drain()).toEqual([]);
  state.account = loader(3, 4n);
  const other = { ...execution, index: 9n };
  expect(await monitor.poll(watch, [
    execution, { ...other, guard: target }, { ...other, target: guard },
    { ...other, action: "UpdateConfig" }, { ...other, verified: false },
  ])).toBe("unverified");
  state.account = loader(3, 5n);
  expect(await monitor.poll(watch, [])).toBe("unverified");
  state.account = loader(3, 2n);
  expect(await monitor.poll(watch, [])).toBe("stale");
  const alerts = await drain();
  expect(alerts).toHaveLength(2);
  expect(alerts.every((message) => message.includes("E12") && message.includes("chưa xác minh"))).toBe(true);
});

it("AC6 E11 stays silent when authority left the PDA through an executed Guard proposal, then stops watching", async () => {
  const { state, monitor, drain } = await loopback();
  expect(await monitor.poll(watch, [])).toBe("baseline");
  // Authority mới khác PDA (toàn số 0 → None không dùng; đổi sang khoá `target`).
  state.account = loader(3, 1n);
  state.account.data.set(getAddressEncoder().encode(target), 13);
  const handover: Execution = {
    event: "E5", guard, target, index: 3n, verified: true, action: "SetProgramAuthority", newAuthority: target,
  };
  // Đề xuất trao cho khoá khác thì không giải thích được.
  expect(await monitor.poll(watch, [{ ...handover, newAuthority: guard }])).toBe("unchanged");
  expect(await drain()).toEqual([expect.stringContaining("E11")]);
  state.account = loader(3, 1n);
  await monitor.poll(watch, []);
  state.account.data.set(getAddressEncoder().encode(target), 13);
  const calls = state.calls;
  expect(await monitor.poll(watch, [handover])).toBe("released");
  expect(await monitor.poll(watch, [])).toBe("released");
  expect(state.calls).toBe(calls + 1);
  expect(await drain()).toEqual([]);
});

it("AC8 E13 alerts only operator strictly after 15 minutes, resets on recovery and ignores quota", async () => {
  const { state, monitor, drain } = await loopback();
  state.http = 503;
  await monitor.poll(watch);
  state.now = 900_000;
  await monitor.poll(watch);
  expect(await drain()).toEqual([]);
  state.now++;
  await monitor.poll(watch);
  await monitor.poll(watch);
  expect(await drain()).toEqual([expect.stringMatching(/^operator .*E13/)]);
  state.http = 200;
  await monitor.poll(watch);
  state.http = 503;
  await monitor.poll(watch);
  state.now += 900_001;
  await monitor.poll(watch);
  expect(await drain()).toEqual([expect.stringMatching(/^operator .*E13/)]);
  state.http = 429;
  await expect(monitor.poll(watch)).rejects.toThrow(RpcQuota);
  state.now += 900_001;
  state.http = 503;
  await monitor.poll(watch);
  const calls = state.calls;
  state.others = 80;
  state.now += 900_001;
  await expect(monitor.poll(watch)).rejects.toThrow("Credit limit");
  expect(state.calls).toBe(calls);
  expect(await drain()).toEqual([]);
});

it("demo offline C AC6 AC8 AC16 E11 E12 outage recovery and quota", async () => {
  mkdirSync(watcherDirectory(), { recursive: true });
  const dir = mkdtempSync(join(watcherDirectory(), "test-monitor-"));
  let store = new WatcherStore(dir);
  cleanup.push(async () => { store.close(); rmSync(dir, { recursive: true }); });
  let now = 0, mode = "ok";
  let row: Account | null = loader(3);
  const clock = { now: () => now, sleep: async () => {} };
  const rpc = new MeteredRpc<Account | null>({
    credit_budget_monthly: 100, prices: { getMultipleAccounts: 1 }, retries: 0, timeout_ms: 1000, backoff_ms: 1,
  }, { reserve: (...args) => store.reserve(...args) }, () => 0, async () => {
    if (mode === "offline") throw new Error("offline");
    if (mode === "quota") throw new RpcQuota();
    return [row];
  }, clock);
  const sent: [number, string, string][] = [];
  const send = async (to: string, message: string) => { sent.push([now, to, message.match(/\bE\d+\b/)![0]]); };
  const poll = async () => {
    const monitor = new AccountMonitor(rpc, store, clock, { channel: "discord", destination: "ops" });
    const result = await monitor.poll(watch);
    await dispatch(store, { telegram: send, discord: send }, clock.now);
    return result;
  };
  expect(await poll()).toBe("baseline");
  row = null;
  expect(await poll()).toBe("account_missing");
  expect(sent).toHaveLength(0);
  row = loader(3, 2n, false);
  expect(await poll()).toBe("unverified");
  mode = "offline";
  expect(await poll()).toBe("rpc_failure");
  const before = store.snapshot("rpc", "outage");
  store.close();
  store = new WatcherStore(dir);
  expect(store.snapshot("rpc", "outage")).toBe(before);
  now = 900001;
  await poll();
  expect(sent).toEqual([[0, "guardian", "E11"], [0, "guardian", "E12"], [900001, "ops", "E13"]]);
  mode = "ok";
  expect(await poll()).toBe("unchanged");
  expect(store.snapshot("rpc", "outage")).toBe("null");
  mode = "quota";
  await expect(poll()).rejects.toThrow(RpcQuota);
  expect(store.usage("1970-01").local).toBe(7);
  console.log(JSON.stringify({ scenario: "C", before, after: store.snapshot("rpc", "outage"), credits: 7, sent }));
});

it("AC15 never hashes header-only payloads or accepts truncated TLV data", () => {
  expect(() => executableHash(decodeProgramData(loader(3)).payload)).toThrow("Missing executable");
  expect(() => executableHash(decodeBuffer(loader(1)).payload)).toThrow("Missing executable");
  const acc = mint(true);
  expect(() => decodeMint({ ...acc, data: acc.data.subarray(0, 170) })).toThrow();
});

it("E14 reports an upgrade or authority change of a program guardians depend on (G9)", async () => {
  const { state, monitor, drain } = await loopback();
  const vector: Dependency = {
    name: "Vector", program: target, programData: guard, contacts: [{ channel: "discord", destination: "ops" }],
  };
  expect(await monitor.pollDependencies([vector])).toEqual(["baseline"]);
  expect(await monitor.pollDependencies([vector])).toEqual(["unchanged"]);
  expect(await drain()).toEqual([]);

  state.account = loader(3, 5n);
  expect(await monitor.pollDependencies([vector])).toEqual(["changed"]);
  const [upgrade, ...rest] = await drain();
  expect(rest).toEqual([]);
  expect(upgrade).toMatch(/^ops \[Khẩn cấp\] E14/);
  expect(upgrade).toContain("slot 1 → 5");

  state.account = loader(3, 5n, false);
  await monitor.pollDependencies([vector]);
  expect(await drain()).toEqual([expect.stringContaining("→ None")]);

  // RPC trả slot cũ hơn: không báo, giữ trạng thái.
  state.account = loader(3, 4n);
  expect(await monitor.pollDependencies([vector])).toEqual(["stale"]);
  expect(await drain()).toEqual([]);
  expect(state.calls).toBe(5);
});
