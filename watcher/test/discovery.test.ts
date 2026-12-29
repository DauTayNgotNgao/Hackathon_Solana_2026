import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { address, getAddressEncoder, getBase58Encoder, type Address } from "@solana/kit";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { TOKEN_2022_PROGRAM_ADDRESS } from "@solana-program/token-2022";
import { afterEach, beforeEach, expect, it } from "vitest";
import { watcherDirectory } from "../src/config.js";
import { decodeMint, loaderV3, type Account } from "../src/decode.js";
import { programDataAddress } from "../src/dependencies.js";
import { configuredWatches, Discovery, mergeWatches, type Filter, type PageTransport } from "../src/discovery.js";
import { executionsOf } from "../src/diff.js";
import { AccountMonitor, executionsFromLog, type Watch } from "../src/monitor.js";
import { MeteredRpc } from "../src/rpc.js";
import { dispatch, WatcherStore } from "../src/store.js";

const guard = address("11111111111111111111111111111111");
const pda = TOKEN_PROGRAM_ADDRESS;
const stranger = address("SysvarRent111111111111111111111111111111111");
const program = address("Fa1con512JSkR6QYzxz7Sm3GVs6ETLwoSyexMSrMcHMb");
const mintA = TOKEN_2022_PROGRAM_ADDRESS;
const enc = getAddressEncoder();
const settings = { credit_budget_monthly: 1000, prices: { getMultipleAccounts: 1 }, retries: 0, timeout_ms: 1000, backoff_ms: 1 };
const contacts = [{ channel: "telegram" as const, destination: "g1" }];

let dir: string, store: WatcherStore;
beforeEach(() => {
  mkdirSync(watcherDirectory(), { recursive: true });
  dir = mkdtempSync(join(watcherDirectory(), "test-discovery-"));
  store = new WatcherStore(dir);
});
afterEach(() => { store.close(); rmSync(dir, { recursive: true }); });

const credits = () => (store as unknown as { db: { prepare(s: string): { pluck(): { get(): number } } } })
  .db.prepare("SELECT COALESCE(SUM(local),0) FROM credit").pluck().get();

function programData(authority: Address | null, slot = 1n) {
  const data = Buffer.alloc(45);
  data.writeUInt32LE(3);
  data.writeBigUInt64LE(slot, 4);
  if (authority) { data[12] = 1; data.set(enc.encode(authority), 13); }
  return { owner: loaderV3, data } as Account;
}

/** Mint Token-2022 có extension MintCloseAuthority (loại 3). */
function closeMint(close: Address) {
  const data = Buffer.alloc(166 + 4 + 32);
  data.writeUInt32LE(1); data.set(enc.encode(pda), 4); data[44] = 6; data[45] = 1; data[165] = 1;
  data.writeUInt16LE(3, 166); data.writeUInt16LE(32, 168); data.set(enc.encode(close), 170);
  return { owner: TOKEN_2022_PROGRAM_ADDRESS, data } as Account;
}

it("AC22 decodes Token-2022 extension authorities the Guard can hold", () => {
  expect(decodeMint(closeMint(stranger)).extensions).toEqual({ close_mint: stranger });
});

it("AC22 discovery filters ProgramData and mints by the Authority PDA, pages are capped and metered", async () => {
  const calls: [Address, Filter[], string | undefined][] = [];
  const programDataKey = await programDataAddress(program);
  const transport: PageTransport = async (owner, filters, key) => {
    calls.push([owner, filters, key]);
    const bytes = filters.flatMap((f) => "memcmp" in f ? [[f.memcmp.offset, [...getBase58Encoder().encode(f.memcmp.bytes)]]] : []);
    if (owner === loaderV3 && bytes.some(([o]) => o === 12)) return { accounts: [programDataKey], paginationKey: null };
    if (owner === loaderV3) return { accounts: [program], paginationKey: null };
    if (owner === TOKEN_PROGRAM_ADDRESS && bytes.some(([o]) => o === 0)) {
      return key ? { accounts: [], paginationKey: null } : { accounts: [mintA], paginationKey: "next" };
    }
    return { accounts: [], paginationKey: null };
  };
  const discovery = new Discovery(settings, store, () => 0, transport);
  const watches = await discovery.discover(guard, pda, contacts);
  expect(watches.map((w) => [w.role, w.target])).toEqual([["upgrade", program], ["mint", mintA]]);
  expect(watches[0]).toMatchObject({ programData: programDataKey, expected: pda });
  const [owner, filters] = calls[0]!;
  expect(owner).toBe(loaderV3);
  const pdaFilter = filters.find((f) => "memcmp" in f && f.memcmp.offset === 12) as { memcmp: { bytes: string } };
  expect([...getBase58Encoder().encode(pdaFilter.memcmp.bytes)]).toEqual([1, ...enc.encode(pda)]);
  // 1 trang ProgramData + 1 trang Program + 2 trang mint (có phân trang) + 3 truy vấn mint/freeze trống.
  expect(calls).toHaveLength(7);
  expect(credits()).toBe(7);

  const endless = new Discovery(settings, store, () => 0, async () => ({ accounts: [mintA], paginationKey: "more" }));
  await expect(endless.all(TOKEN_PROGRAM_ADDRESS, [])).rejects.toThrow("page limit");
});

it("AC22 configured entries cover extension authorities and merge with discovery without duplicates", async () => {
  const configured = await configuredWatches(guard, pda,
    [{ program }, { mint: mintA, authority: "CloseMint" }, { mint: mintA }], contacts);
  expect(configured.map((w) => w.role)).toEqual(["upgrade", "close_mint", "mint"]);
  await expect(configuredWatches(guard, pda, [{ mint: mintA, authority: "TokenMetadata" }], contacts)).rejects.toThrow();
  const discovered: Watch[] = [{ guard, expected: pda, contacts, role: "mint", target: mintA }];
  expect(mergeWatches(configured, discovered)).toHaveLength(3);
});

it("AC6 AC16 AC22 batch check: one call per kind, E11 on an extension authority, released targets cost nothing", async () => {
  const accounts = new Map<Address, Account>([[await programDataAddress(program), programData(pda)], [mintA, closeMint(pda)]]);
  const requests: [number, unknown][] = [];
  const rpc = new MeteredRpc<Account | null>(settings, store, () => 0, async (keys, _signal, slice) => {
    requests.push([keys.length, slice]);
    return keys.map((k) => accounts.get(k) ?? null);
  });
  const monitor = new AccountMonitor(rpc, store, { now: () => 0 }, { channel: "discord", destination: "ops" });
  const watches = await configuredWatches(guard, pda, [{ program }, { mint: mintA, authority: "CloseMint" }], contacts);
  expect(await monitor.pollAll(watches)).toEqual(["baseline", "baseline"]);
  expect(requests).toEqual([[1, { offset: 0, length: 45 }], [1, undefined]]);

  // Quyền đóng mint bị đổi ngoài Guard → E11. Program được nâng cấp không qua Guard → E12.
  accounts.set(mintA, closeMint(stranger));
  accounts.set(await programDataAddress(program), programData(pda, 5n));
  expect(await monitor.pollAll(watches)).toEqual(["unverified", "unchanged"]);
  const sent: string[] = [];
  await dispatch(store, { telegram: async (_to, m) => { sent.push(m.match(/\bE\d+\b/)![0]); }, discord: async () => {} }, () => 0);
  expect(sent.sort()).toEqual(["E11", "E12"]);

  // Nhật ký thực thi của Guard (snapshot "guard-fixture") giải thích lần chuyển quyền hợp lệ → thôi theo dõi.
  const handover = {
    guard, index: 4n, proposer: guard, by_guardian: false, mode_epoch: 0, created_at: 0n, eta: 0n, approvals: 0,
    status: 1 as const, fast_track: false, executed_at: 1n,
    action: { name: "SetProgramAuthority", params: { program, new_authority: stranger } },
  };
  const snapshot = JSON.stringify({ executions: [handover] }, (_, v) => typeof v === "bigint" ? { bigint: String(v) } : v);
  store.save(guard, "guard-fixture", snapshot, []);
  expect(executionsFromLog(executionsOf(snapshot))[0]).toMatchObject({ event: "E5", target: program, newAuthority: stranger });
  accounts.set(await programDataAddress(program), programData(stranger, 5n));
  expect((await monitor.pollAll(watches))[0]).toBe("released");
  requests.length = 0;
  expect(await monitor.pollAll(watches)).toEqual(["released", "unchanged"]);
  expect(requests).toEqual([[1, undefined]]);
});
