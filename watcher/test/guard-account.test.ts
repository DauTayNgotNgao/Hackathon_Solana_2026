import { readFileSync } from "node:fs";
import { address, type Address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { decodeGuard, decodeProposal, proposalAddress } from "../src/guard-account.js";
import { liveBatch, liveSource, rpcTransport } from "../src/live.js";
import { RpcQuota } from "../src/rpc.js";

// Accounts written by the real Authority Guard program on a local validator
// (regenerate: README "Chạy với Guard thật"). Expected values come from the inputs of that run.
const fixtures = JSON.parse(readFileSync(new URL("./fixtures/guard-accounts.json", import.meta.url), "utf8"));
const program: Address = fixtures.program;
const big = (value: unknown): unknown => typeof value === "string" && /^-?\d+$/.test(value) ? BigInt(value) : value;
// Trong Guard, fast_track_threshold là số JSON nên giữ nguyên; trong UpdateConfig nó là chuỗi, thành bigint.
const revive = (expected: Record<string, unknown>) => JSON.parse(JSON.stringify(expected), (key, value) =>
  ["guard_id", "operator_delay", "guardian_delay", "proposal_count", "index", "delay", "threshold", "fast_track_threshold"].includes(key)
    ? big(value) : value);
interface Row { name: string; address: Address; owner: string; data: string; expect: Record<string, unknown> }
const account = (row: { owner: string; data: string }) =>
  ({ owner: address(row.owner), data: new Uint8Array(Buffer.from(row.data, "base64")) });

describe("AC17 Guard and Proposal decoder against real program accounts", () => {
  it.each(fixtures.guards as Row[])("Guard $name", (row) => {
    expect(decodeGuard(row.address, account(row), program)).toMatchObject(revive(row.expect));
  });

  it.each(fixtures.proposals as Row[])("Proposal $name", (row) => {
    const { delay, ...expected } = revive(row.expect);
    const decoded = decodeProposal(account(row), program);
    expect(decoded).toMatchObject(expected);
    expect(decoded.eta - decoded.created_at).toBe(delay);
    if (decoded.status === 1) expect(decoded.executed_at).toBeGreaterThanOrEqual(decoded.created_at);
    else expect(decoded.executed_at).toBe(0n);
  });

  it("Proposal PDA matches the address the program created", async () => {
    const guard = fixtures.guards[0].address;
    const raw = fixtures.proposals[0];
    const pda = await proposalAddress(program, guard, 0n);
    // The program only creates a Proposal at seeds ["proposal", guard, index LE]; read back through the RPC fake.
    const batch = liveBatch({ program, settings: limits, ledger: { reserve: () => {} }, externalUsage: () => 0,
      transport: async (keys) => keys.map((k) => k === pda ? account(raw) : null) });
    const rows = await liveSource(batch, guard).read([0n, 1n]);
    expect(rows.get(0n)?.index).toBe(0n);
    expect(rows.get(1n)).toBeNull();
  });

  it("rejects wrong owner, type, size, padding, guardian slots and action tag", () => {
    const g = fixtures.guards[0];
    const p = fixtures.proposals[0];
    const other = address("11111111111111111111111111111111");
    expect(() => decodeGuard(g.address, { ...account(g), owner: other }, program)).toThrow("owner");
    expect(() => decodeProposal(account(g), program)).toThrow("type");
    const short = account(p);
    expect(() => decodeProposal({ ...short, data: short.data.subarray(0, 333) }, program)).toThrow("type");
    const tagged = account(p);
    tagged.data[0] ^= 1;
    expect(() => decodeProposal(tagged, program)).toThrow("type");
    const padded = account(p);
    padded.data[333] = 1;
    expect(() => decodeProposal(padded, program)).toThrow("padding");
    const action = account(p);
    action.data[113] = 9;
    expect(() => decodeProposal(action, program)).toThrow("action");
    const slots = account(g);
    slots.data[80 + 32 * 4] = 1; // guardian_count is 2: slot 5 must stay zero
    expect(() => decodeGuard(g.address, slots, program)).toThrow("slots");
    const mode = account(g);
    mode.data[258] = 2;
    expect(() => decodeGuard(g.address, mode, program)).toThrow();
    const fast = account(g);
    fast.data[273] = 1; // phải là 0 hoặc từ 2 phiếu trở lên
    expect(() => decodeGuard(g.address, fast, program)).toThrow("fast track");
    expect(() => decodeGuard(g.address, { ...account(g), data: account(g).data.subarray(0, 273) }, program)).toThrow("type");
  });

  it("decodes every token authority kind of the Guard, rejects unknown ones (G7)", () => {
    const row = (fixtures.proposals as Row[]).find((r) => r.name === "token-freeze-none")!;
    const at = 113 + 1 + 32; // tag SetTokenAuthority, mint, rồi authority_type
    const kinds: Record<number, string> = { 1: "FreezeAccount", 3: "CloseMint", 12: "Pause", 14: "ConfidentialTransferFeeConfig", 15: "PermissionedBurn", 17: "TokenGroup" };
    for (const [value, name] of Object.entries(kinds)) {
      const changed = account(row);
      changed.data[at] = Number(value);
      expect(decodeProposal(changed, program).action).toMatchObject({ name: "SetTokenAuthority", params: { authority_type: name } });
    }
    const unknown = account(row);
    unknown.data[at] = 18;
    expect(() => decodeProposal(unknown, program)).toThrow("token authority");
  });
});

const limits = { credit_budget_monthly: 1000, prices: { getMultipleAccounts: 1 }, retries: 0, timeout_ms: 1000,
  backoff_ms: 1 };

describe("rpcTransport", () => {
  const keys = [address("11111111111111111111111111111111"), address(program)];
  function fake(status: number, body: unknown, seen: unknown[] = []) {
    return (async (_url: unknown, init: { body: string }) => {
      seen.push(JSON.parse(init.body));
      return new Response(JSON.stringify(body), { status });
    }) as unknown as typeof fetch;
  }

  it("sends getMultipleAccounts with base64 and dataSlice and decodes rows", async () => {
    const seen: { method: string; params: [string[], Record<string, unknown>] }[] = [];
    const read = rpcTransport("http://127.0.0.1:8899", fake(200, { result: { value: [null,
      { owner: program, data: [Buffer.from([1, 2]).toString("base64"), "base64"] }] } }, seen));
    const rows = await read(keys, new AbortController().signal, { offset: 0, length: 45 });
    expect(seen[0].method).toBe("getMultipleAccounts");
    expect(seen[0].params[1]).toEqual({ encoding: "base64", commitment: "confirmed", dataSlice: { offset: 0, length: 45 } });
    expect(rows[0]).toBeNull();
    expect([...rows[1]!.data]).toEqual([1, 2]);
  });

  it("maps 429 to RpcQuota and rejects errors or short answers", async () => {
    const signal = new AbortController().signal;
    await expect(rpcTransport("http://x", fake(429, {}))(keys, signal)).rejects.toBeInstanceOf(RpcQuota);
    await expect(rpcTransport("http://x", fake(500, {}))(keys, signal)).rejects.toThrow("HTTP 500");
    await expect(rpcTransport("http://x", fake(200, { error: { code: -32000 } }))(keys, signal)).rejects.toThrow();
    await expect(rpcTransport("http://x", fake(200, { result: { value: [null] } }))(keys, signal)).rejects.toThrow();
    expect(() => rpcTransport("file:///etc/passwd")).toThrow("Invalid RPC URL");
  });
});

describe("externalUsage for npm run watch", () => {
  it("reads the team's monthly credit from LOCAL_DIR/watcher and blocks when unknown", async () => {
    const { mkdirSync, writeFileSync, rmSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { watcherDirectory } = await import("../src/config.js");
    const { externalUsage } = await import("../src/main.js");
    mkdirSync(watcherDirectory(), { recursive: true });
    const name = `usage-${process.pid}.json`;
    writeFileSync(join(watcherDirectory(), name), JSON.stringify({ "2026-12": 1234, "2027-01": -1 }));
    try {
      const read = externalUsage(name);
      expect(read("2026-12")).toBe(1234);
      expect(read("2027-01")).toBeUndefined();
      expect(read("2026-11")).toBeUndefined();
      expect(externalUsage(undefined)("2026-12")).toBeUndefined();
      expect(externalUsage("../secrets.json")("2026-12")).toBeUndefined();
      expect(externalUsage("missing.json")("2026-12")).toBeUndefined();
    } finally {
      rmSync(join(watcherDirectory(), name));
    }
  });
});
