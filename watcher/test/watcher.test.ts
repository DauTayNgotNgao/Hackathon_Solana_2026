import Database from "better-sqlite3";
import { address } from "@solana/kit";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { configuredSenders, liveEnabled, loadConfig, watcherDirectory } from "../src/config.js";
import { MeteredRpc, type AccountTransport } from "../src/rpc.js";
import { WatcherStore, dispatch, type Intent } from "../src/store.js";

const key = address("11111111111111111111111111111111");
const settings = {
  credit_budget_monthly: 100,
  prices: { getMultipleAccounts: 2 },
  retries: 2,
  timeout_ms: 100,
  backoff_ms: 10,
};
const month = "2026-12";
let store: WatcherStore;
let dir: string;
let time: number;
const clock = { now: () => time, sleep: vi.fn(async () => {}) };

beforeEach(() => {
  time = Date.UTC(2026, 11, 31);
  clock.sleep.mockClear();
  mkdirSync(watcherDirectory(), { recursive: true });
  dir = mkdtempSync(join(watcherDirectory(), "test-"));
  store = new WatcherStore(dir);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  store.close();
  rmSync(dir, { recursive: true });
});

function restart() {
  store.close();
  store = new WatcherStore(dir);
}

it("AC12 reserves before every attempt and stops exactly at 80% across restart", async () => {
  const transport = vi.fn(async () => {
    expect(store.usage(month)).toEqual({ others: 78, local: 2 });
    throw new Error("retry");
  });
  await expect(new MeteredRpc(settings, store, () => 78, transport, clock)
    .getMultipleAccounts([key])).rejects.toThrow("Credit limit");
  restart();
  await expect(new MeteredRpc(settings, store, () => 0, transport, clock)
    .getMultipleAccounts([key])).rejects.toThrow("Credit limit");
  expect(transport).toHaveBeenCalledTimes(1);
  expect(store.usage(month)).toEqual({ others: 78, local: 2 });
});

it("AC12 rejects over-budget, missing shared usage and invalid price before RPC", async () => {
  const send = vi.fn(async () => [key]);
  for (const total of [undefined, -1, 79, 81]) {
    const rpc = new MeteredRpc(settings, store, () => total, send, clock);
    await expect(rpc.getMultipleAccounts([key])).rejects.toThrow();
  }
  expect(() => new MeteredRpc({ ...settings, prices: { getMultipleAccounts: 0 } }, store, () => 0, send))
    .toThrow();
  expect(send).not.toHaveBeenCalled();
  expect(store.usage(month).local).toBe(0);
  expect(liveEnabled).toBe(true);
});

it("AC12 excludes local usage from external totals and resets at UTC month boundary", async () => {
  const other = new WatcherStore(dir);
  try {
    store.reserve(month, 76, 2, 100);
    other.reserve(month, 76, 2, 100);
    expect(() => store.reserve(month, 76, 2, 100)).toThrow();
    expect(other.usage(month)).toEqual({ local: 4, others: 76 });
    time = Date.UTC(2027, 0, 1);
    const rpc = new MeteredRpc(settings, other, (m) => m === "2027-01" ? 1 : undefined, async () => [key], clock);
    await rpc.getMultipleAccounts([key]);
    expect(store.usage("2027-01")).toEqual({ local: 2, others: 1 });
  } finally {
    other.close();
  }
});

it("AC12 splits 201 accounts into 100, 100, 1 and preserves dataSlice and response order", async () => {
  const lengths: number[] = [];
  const slice = { offset: 0, length: 45 };
  const send: AccountTransport<number> = async (keys, signal, actual) => {
    expect(actual).toEqual(slice);
    expect(signal.aborted).toBe(false);
    lengths.push(keys.length);
    return keys.map(() => lengths.length);
  };
  const rpc = new MeteredRpc(settings, store, () => 0, send, clock);
  expect(await rpc.getMultipleAccounts([])).toEqual([]);
  const result = await rpc.getMultipleAccounts(Array(201).fill(key), slice);
  expect(lengths).toEqual([100, 100, 1]);
  expect(result).toEqual([...Array(100).fill(1), ...Array(100).fill(2), 3]);
  expect(store.usage(month).local).toBe(6);
});

it("AC12 stops before a second batch would exceed the monthly budget", async () => {
  const send = vi.fn(async () => Array(100).fill(key));
  const rpc = new MeteredRpc(settings, store, () => 77, send, clock);
  await expect(rpc.getMultipleAccounts(Array(101).fill(key))).rejects.toThrow("Credit limit");
  expect(send).toHaveBeenCalledTimes(1);
  expect(store.usage(month)).toEqual({ local: 2, others: 77 });
});

it("AC12 rechecks the UTC month and shared usage on retry", async () => {
  const retryClock = { now: clock.now, sleep: async () => { time = Date.UTC(2027, 0, 1); } };
  const send = vi.fn(async () => [key]).mockRejectedValueOnce(new Error("temporary"));
  const rpc = new MeteredRpc(settings, store, (m) => m === month ? 78 : 3, send, retryClock);
  expect(await rpc.getMultipleAccounts([key])).toEqual([key]);
  expect(store.usage(month)).toEqual({ local: 2, others: 78 });
  expect(store.usage("2027-01")).toEqual({ local: 2, others: 3 });
});

it("AC12 counts transient failures and backs off before success", async () => {
  const send = vi.fn(async () => [key]).mockRejectedValueOnce(new Error("temporary"));
  const rpc = new MeteredRpc(settings, store, () => 5, send, clock);
  expect(await rpc.getMultipleAccounts([key])).toEqual([key]);
  expect(clock.sleep.mock.calls).toEqual([[10]]);
  expect(store.usage(month)).toEqual({ local: 4, others: 5 });
});

it("AC12 bounds timeouts even when transport ignores abort", async () => {
  vi.useFakeTimers();
  const signals: AbortSignal[] = [];
  const send: AccountTransport<string> = (_, signal) => {
    signals.push(signal);
    return new Promise(() => {});
  };
  const rpc = new MeteredRpc(settings, store, () => 0, send, clock);
  const assertion = expect(rpc.getMultipleAccounts([key])).rejects.toThrow("attempts exhausted");
  await vi.advanceTimersByTimeAsync(301);
  await assertion;
  expect(clock.sleep.mock.calls).toEqual([[10], [20]]);
  expect(signals.map((signal) => signal.aborted)).toEqual([true, true, true]);
  expect(store.usage(month).local).toBe(6);
});

const initial: Intent = {
  subject: "proposal:42", event: "E1", reminder: "initial",
  channel: "telegram", destination: "guardian", message: "fixture",
};

it("AC7 AC13 retries only the failed channel after disk restart and preserves ack", async () => {
  const intents: Intent[] = [initial, { ...initial, channel: "discord", destination: "main" }];
  const telegram = vi.fn(async () => {});
  const discord = vi.fn(async () => {}).mockRejectedValueOnce(new Error("offline"));
  store.save("a", "guard", "one", intents);
  store.acknowledge("a", "42", "actor", time);
  expect(await dispatch(store, { telegram, discord }, clock.now)).toBe(1);
  restart();
  expect(store.snapshot("a", "guard")).toBe("one");
  expect(store.acknowledged("a", "42")).toBe(true);
  expect(store.acknowledged("b", "42")).toBe(false);
  store.save("a", "guard", "two", intents);
  expect(await dispatch(store, { telegram, discord }, clock.now)).toBe(0);
  restart();
  await dispatch(store, { telegram, discord }, clock.now);
  expect(telegram).toHaveBeenCalledTimes(1);
  expect(discord).toHaveBeenCalledTimes(2);
});

it("AC13 distinguishes guards, reminders, events, destinations and lockdown epochs", async () => {
  const send = vi.fn(async () => {});
  store.save("a", "guard", "state", [
    initial, initial, { ...initial, reminder: "1h" }, { ...initial, destination: "other" },
    { ...initial, event: "E4" }, { ...initial, event: "E7", subject: "epoch:1" },
    { ...initial, event: "E7", subject: "epoch:3" },
  ]);
  store.save("b", "guard", "state", [initial]);
  await dispatch(store, { telegram: send, discord: send }, clock.now);
  expect(send).toHaveBeenCalledTimes(7);
});

it("AC13 rolls back snapshot and preceding intents together", () => {
  store.save("a", "guard", "before", []);
  expect(() => store.save("a", "guard", "after", [initial, { ...initial, event: "E7" }])).toThrow();
  expect(store.snapshot("a", "guard")).toBe("before");
  expect(store.claim(time, 0)).toBeUndefined();
});

it("AC13 recovers a crashed worker and ignores a late completion from an old lease", () => {
  store.save("a", "guard", "one", [initial]);
  const first = store.claim(time, 0)!;
  restart();
  expect(store.claim(time, 0)).toBeUndefined();
  const second = store.claim(time + 60_000, 0)!;
  expect(second.id).toBe(first.id);
  store.finish(first, time);
  store.finish(second, null);
  expect(store.claim(time + 60_001, 0)?.id).toBe(first.id);
});

it("AC14 uses only injected credentials and fake fetch for both channels", async () => {
  vi.stubEnv("LOCAL_DIR", dir);
  mkdirSync(watcherDirectory());
  writeFileSync(join(watcherDirectory(), "watcher.config.yaml"), JSON.stringify({
    ...settings, rpc_url_env: "RPC", telegram_token_env: "TG", discord_webhook_env: "CHAT",
  }));
  const config = loadConfig();
  const env = (name: string) => name === "TG" ? "fixture" : "https://example.invalid/mock";
  const fake = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json({ ok: false }))
    .mockResolvedValueOnce(new Response(null, { status: 429 }))
    .mockRejectedValueOnce(new Error("sensitive transport detail"));
  // Live is on: the default fetch is accepted (nothing is sent here).
  expect(typeof configuredSenders(config, env).telegram).toBe("function");
  const senders = configuredSenders(config, env, fake);
  await senders.telegram("chat", "hello");
  await senders.discord("main", "world");
  expect(JSON.parse(String(fake.mock.calls[0][1]?.body))).toEqual({ chat_id: "chat", text: "hello" });
  expect(JSON.parse(String(fake.mock.calls[1][1]?.body)).content).toBe("world");
  await expect(senders.telegram("chat", "hello")).rejects.toThrow("Telegram delivery failed");
  await expect(senders.discord("main", "world")).rejects.toThrow("Discord delivery failed");
  await expect(senders.discord("main", "world")).rejects.toThrow("Discord delivery failed");
  await expect(senders.discord("unknown", "world")).rejects.toThrow("Unknown Discord destination");
  expect(fake).toHaveBeenCalledTimes(5);
});

it("AC13 receipt before finish can duplicate exactly at lease expiry", async () => {
  const send = vi.fn(async () => {});
  store.save("a", "guard", "one", [initial]);
  const first = store.claim(time, 0)!;
  await send();
  restart();
  time += 59999;
  await dispatch(store, { telegram: send, discord: send }, clock.now);
  expect(send).toHaveBeenCalledTimes(1);
  time++;
  await dispatch(store, { telegram: send, discord: send }, clock.now);
  expect(send).toHaveBeenCalledTimes(2);
  store.finish(first, null);
  restart();
  time += 60000;
  await dispatch(store, { telegram: send, discord: send }, clock.now);
  expect(send).toHaveBeenCalledTimes(2);
});

it("AC13 rejects empty routing keys and rolls back", () => {
  for (const field of ["event", "subject", "destination", "channel", "reminder"]) {
    expect(() => store.save("a", "guard", "new", [{ ...initial, [field]: "" }])).toThrow();
    expect(store.snapshot("a", "guard")).toBeUndefined();
  }
});

it("AC13 rejects incompatible DB without altering old data or holding its file", () => {
  const path = join(dir, "invalid");
  mkdirSync(path);
  const db = new Database(join(path, "watcher.sqlite"));
  db.exec("CREATE TABLE outbox(legacy INTEGER); INSERT INTO outbox VALUES (7)");
  try {
    expect(() => {
      const invalid = new WatcherStore(path);
      invalid.close();
    }).toThrow();
    expect(db.prepare("SELECT * FROM outbox").all()).toEqual([{ legacy: 7 }]);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()).toEqual([{ name: "outbox" }]);
  } finally { db.close(); }
  rmSync(path, { recursive: true });
});

it("AC13 legacy expiry upgrade preserves ledger, ACK, pending and outbox across restart", () => {
  store.reserve(month, 7, 1, 100);
  store.acknowledge("a", "1", "fixture", time);
  store.save("a", "guard", "pending", [initial]);
  store.close();
  const db = new Database(join(dir, "watcher.sqlite"));
  db.exec("ALTER TABLE outbox DROP COLUMN expires_at");
  db.close();
  store = new WatcherStore(dir);
  restart();
  expect(store.usage(month)).toEqual({ local: 1, others: 7 });
  expect(store.acknowledged("a", "1")).toBe(true);
  expect(store.snapshot("a", "guard")).toBe("pending");
  expect(store.claim(time, 0)).toMatchObject(initial);
});

it("AC13 contention, transaction failure, ACK after claim and stale completion", () => {
  const db = new Database(join(dir, "watcher.sqlite"), { timeout: 0 });
  try {
    store.save("a", "guard", "one", [initial]);
    store["db"].pragma("busy_timeout = 0");
    db.exec("BEGIN IMMEDIATE");
    expect(() => store.save("a", "guard", "blocked", [])).toThrow(/locked/);
    expect(() => db.prepare("UPDATE snapshot SET data='two'").run()).not.toThrow();
    expect(store.snapshot("a", "guard")).toBe("one");
    db.exec("ROLLBACK");
    db.exec("CREATE TRIGGER fail BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT, 'injected'); END");
    expect(() => store.save("a", "guard", "after", [{ ...initial, event: "E7", subject: "epoch:2" }])).toThrow("injected");
    expect(store.snapshot("a", "guard")).toBe("one");
    db.exec("DROP TRIGGER fail");
    store.finish(store.claim(time, 0)!, time);
    store.save("a", "guard", "two", [{ ...initial, reminder: "after-1h" }]);
    const item = store.claim(time, 0)!;
    const other = new WatcherStore(dir);
    try {
      expect(other.claim(time, 0)).toBeUndefined();
      expect(other.acknowledge("a", "42", "actor", time)).toBe(true);
      expect(store.acknowledge("a", "42", "actor", time)).toBe(false);
      store.finish(item, null);
      expect(other.claim(time + 60000, 0)).toBeUndefined();
    } finally { other.close(); }
  } finally { db.close(); }
});
