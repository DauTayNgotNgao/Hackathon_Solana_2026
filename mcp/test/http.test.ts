import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, rmdir, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import "./loopback.js";
import { facilitator, payer, receiptFor, transactionFor } from "./fake-facilitator.js";
import { decodePaymentRequiredHeader, decodePaymentResponseHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import type { PaymentPayload, SettleResponse } from "@x402/core/types";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startMockHttp } from "../src/http.js";
import { queryProgramRisk } from "../src/program-risk.js";
import { readSnapshot } from "../src/risk-snapshot.js";

const payTo = "gBxS1f6uyyGPuW5MzGBukidSb71jdsCb5fZaoSzULE5";
const network = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";
const asset = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
let server: Awaited<ReturnType<typeof startMockHttp>>;
let programId: string;
const feePayer = "1".repeat(32);
let now: number;
let mock: ReturnType<typeof facilitator>;
let verify: typeof mock.verify;
let settle: typeof mock.settle;

beforeEach(async () => {
  vi.stubEnv("LOCAL_DIR", "mcp/test/fixtures");
  const snapshot = await readSnapshot();
  if (snapshot.status !== "ready") throw new Error("Fixture unavailable");
  programId = Object.keys(snapshot.data.programs)[0];
  mock = facilitator();
  ({ verify, settle } = mock);
  now = 0;
  server = await startMockHttp({ ...mock, now: () => now });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await server.close();
});

function call(id = programId) {
  return { name: "check_program_risk", arguments: { program_id: id } };
}

function post(payment?: PaymentPayload, id = programId, batch = false, overrides: Record<string, string> = {}, signal?: AbortSignal) {
  const body = { jsonrpc: "2.0", id: 1, method: "tools/call", params: call(id) };
  const headers = new Headers({ Connection: "close", "Content-Type": "application/json", Accept: "application/json, text/event-stream" });
  for (const [key, value] of Object.entries(overrides)) headers.set(key, value);
  if (payment) headers.set("PAYMENT-SIGNATURE", encodePaymentSignatureHeader(payment));
  return fetch(server.url, { method: "POST", headers, signal, body: JSON.stringify(batch ? [body] : body) });
}

async function denied(response: Response, status = 409) {
  expect(response.status).toBe(status);
  expect(response.headers.has("payment-required")).toBe(false);
  expect(response.headers.has("payment-response")).toBe(false);
  expect(await response.json()).toEqual({ error: status === 409 ? "purchase_conflict" :
    status === 403 ? "verification_failed" : "invalid_proof" });
}

const order = (payment: PaymentPayload) => server.orders.find(String(payment.accepted.extra.memo).slice(5));

async function challenge(response: Response) {
  expect(response.status).toBe(402);
  expect(await response.json()).toEqual({ error: "payment_required" });
  expect(response.headers.has("PAYMENT-RESPONSE")).toBe(false);
  const required = decodePaymentRequiredHeader(response.headers.get("PAYMENT-REQUIRED")!);
  expect(required).toMatchObject({
    x402Version: 2,
    resource: { url: server.url.href },
    accepts: [{ scheme: "exact", network, asset, payTo, amount: "1000", extra: { feePayer, memo: expect.stringMatching(/^risk:[a-f0-9-]{36}$/) } }],
  });
  return { x402Version: 2, resource: required.resource, accepted: required.accepts[0], payload: { transaction: transactionFor(required.accepts[0].extra.memo) } };
}

it("ac7_advertises_devnet_usdc_payment_over_mcp_http and ac8_releases_result_only_after_payment_verification", async () => {
  const client = new Client({ name: "mock-agent", version: "1" });
  let allowFixturePayment = false;
  const steps: string[] = [];
  const transport = new StreamableHTTPClientTransport(server.url, {
    fetch: async (input, init) => {
      const response = await fetch(input, init);
      if (response.status !== 402) return response;
      expect(allowFixturePayment).toBe(true);
      allowFixturePayment = false;
      const proof = await challenge(response);
      steps.push("HTTP 402 → gửi proof giả");
      const headers = new Headers(init?.headers);
      headers.set("PAYMENT-SIGNATURE", encodePaymentSignatureHeader(proof));
      const paid = await fetch(input, { ...init, headers });
      expect(decodePaymentResponseHeader(paid.headers.get("PAYMENT-RESPONSE")!)).toEqual(receiptFor(proof));
      expect(paid.status).toBe(200);
      steps.push("HTTP 200 → receipt giả hợp lệ");
      return paid;
    },
  });
  try {
    await client.connect(transport);
    expect((await client.listTools()).tools.map(({ name }) => name)).toEqual(["check_program_risk"]);
    steps.push("tools/list → check_program_risk");
    for (const [id, status] of [
      ["4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi", "insufficient_data"],
      ["1".repeat(32), "not_found"],
    ]) {
      const free = await client.callTool(call(id));
      expect(free.structuredContent).toMatchObject({ assessment_status: status, records: [] });
      expect(verify).not.toHaveBeenCalled();
      expect(settle).not.toHaveBeenCalled();
      steps.push(status + " → miễn phí (0 verify, 0 settle)");
    }
    allowFixturePayment = true;
    const result = await client.callTool(call());
    expect(result.structuredContent).toEqual(await queryProgramRisk(programId));
    expect(verify).toHaveBeenCalledTimes(1);
    expect(settle).toHaveBeenCalledTimes(1);
    expect(result.structuredContent).toMatchObject({ assessment_status: "assessed", records: [{ risk: 5_000_000 }] });
    steps.push("assessed → risk 5000000 (1 verify, 1 settle giả)");
    console.log(steps.join("\n"));
  } finally {
    await client.close();
  }
});

it("ac8 rejects changed terms, resource, invalid proof, verifier failure and replay", async () => {
  const payment = await challenge(await post());
  for (const field of ["amount", "payTo", "asset", "network", "scheme"]) {
    await denied(await post({ ...payment, accepted: { ...payment.accepted, [field]: "wrong" } }), 400);
  }
  await denied(await post({ ...payment, resource: { url: "http://127.0.0.1/wrong" } }), 400);
  const otherProgram = await post(payment, "1".repeat(32));
  expect(otherProgram.status).toBe(200);
  expect((await otherProgram.json()).result.structuredContent.assessment_status).toBe("not_found");
  await denied(await post({ ...payment, x402Version: 1 }), 400);
  expect(verify).not.toHaveBeenCalled();
  await denied(await post({ ...payment, payload: { transaction: "d3Jvbmc=" } }), 403);
  verify.mockRejectedValueOnce(new Error("private verifier detail"));
  const failure = await post(payment);
  expect(failure.status).toBe(503);
  expect(await failure.json()).toEqual({ error: "service_unavailable" });
  expect(settle).not.toHaveBeenCalled();
  expect(verify).toHaveBeenCalledTimes(2);
  expect(order(payment)?.state).toBe("offered");
  const attempts = await Promise.all([post(payment), post(payment)]);
  expect(attempts.map(({ status }) => status).sort()).toEqual([200, 409]);
  expect(order(payment)?.state).toBe("paid");
  expect([3, 4]).toContain(verify.mock.calls.length);
  await denied(attempts.find(({ status }) => status === 409)!);
  await denied(await post(payment));
  expect(settle).toHaveBeenCalledTimes(1);
});

it("ac8 requires an explicit mock verifier before listening", async () => {
  await expect(startMockHttp()).rejects.toThrow("Mock verifier required");
});

it("ac8 rejects invalid input, batch and missing or corrupt snapshot before payment", async () => {
  const payment = await challenge(await post());
  expect((await post(payment, "invalid")).status).toBe(400);
  expect((await post(payment, programId, true)).status).toBe(400);
  for (const [dir, error] of [["missing", "missing_snapshot"], ["broken", "invalid_snapshot"], ["schema", "invalid_snapshot"]]) {
    vi.stubEnv("LOCAL_DIR", "mcp/test/fixtures/" + dir);
    const response = await post(payment);
    expect(response.status).toBe(503);
    expect(response.headers.has("PAYMENT-REQUIRED")).toBe(false);
    expect(await response.json()).toEqual({ error });
  }
  expect(verify).not.toHaveBeenCalled();
  expect(settle).not.toHaveBeenCalled();
  expect(order(payment)?.state).toBe("offered");
});

it("ac8 refuses an expired synthetic transaction at the deadline", async () => {
  const payment = await challenge(await post());
  now = 60_000;
  await denied(await post(payment));
  expect(verify).not.toHaveBeenCalled();
  expect(order(payment)?.state).toBe("offered");
  expect(settle).not.toHaveBeenCalled();
});

it.each(["unavailable", "timeout", "unknown", "failed", "network", "amount", "payer", "transaction"])(
  "ac8 withholds data and blocks replay after settlement %s", async (mode) => {
    const payment = await challenge(await post());
    settle.mockImplementationOnce(async () => {
      if (mode === "unavailable") throw new Error("private details");
      if (mode === "timeout") return new Promise<never>(() => {});
      return {
        ...receiptFor(payment), success: mode !== "failed", payer: mode === "payer" ? "wrong" : payer,
        transaction: mode === "unknown" ? "" : mode === "transaction" ? "wrong" : receiptFor(payment).transaction,
        network: mode === "network" ? "solana:invalid" : network,
        amount: mode === "amount" ? "999" : "1000",
      };
    });
    const response = await post(payment);
    expect(response.status).toBe(503);
    expect(response.headers.has("PAYMENT-RESPONSE")).toBe(false);
    expect(await response.json()).toEqual({
      error: mode === "unavailable" || mode === "timeout" ? "service_unavailable" : "settlement_unconfirmed",
    });
    expect(order(payment)?.state).toBe("reconcile");
    await denied(await post(payment));
    expect(verify).toHaveBeenCalledTimes(1);
    expect(settle).toHaveBeenCalledOnce();
  },
);

it("ac8 keeps a pending settlement exclusive for concurrent calls", async () => {
  const payment = await challenge(await post());
  let finish!: (receipt: SettleResponse) => void;
  let started!: () => void;
  const entered = new Promise<void>((resolve) => { started = resolve; });
  settle.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; started(); }));
  const pending = post(payment);
  await entered;
  await denied(await post(payment));
  expect(order(payment)?.state).toBe("settling");
  finish(receiptFor(payment));
  expect((await pending).status).toBe(200);
  expect(order(payment)?.state).toBe("paid");
  expect(verify).toHaveBeenCalledTimes(1);
  expect(settle).toHaveBeenCalledOnce();
});

it("ac8 exposes only loopback and refuses cross-origin access", async () => {
  expect(server.url.hostname).toBe("127.0.0.1");
  const response = await fetch(server.url, { method: "POST", headers: { Origin: "https://invalid.example" } });
  expect(response.status).toBe(403);
  expect(verify).not.toHaveBeenCalled();
  expect(settle).not.toHaveBeenCalled();
});

it("ac8 rejects transport errors before verification or settlement", async () => {
  const payment = await challenge(await post());
  for (const [name, value, status] of [
    ["accept", "application/json", 406],
    ["content-type", "text/plain", 415],
    ["mcp-protocol-version", "invalid", 400],
  ] as const) {
    expect((await post(payment, programId, false, { [name]: value })).status).toBe(status);
  }
  expect(verify).not.toHaveBeenCalled();
  expect(settle).not.toHaveBeenCalled();
  expect(order(payment)?.state).toBe("offered");
});

it.each([
  ["1".repeat(32), "not_found"],
  ["US517G5965AydkZ46HS38QLi7UQiSojurfbQfKCELFx", "not_found"],
  ["4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi", "insufficient_data"],
  ["8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR", "revoked"],
])("ac8 never challenges or settles %s (%s)", async (id, status) => {
  const offer = vi.spyOn(server.orders, "offer");
  for (const proof of [undefined, "malformed"]) {
    const response = await post(undefined, id, false, proof ? { "payment-signature": proof } : {});
    expect(response.status).toBe(200);
    expect(response.headers.has("payment-required")).toBe(false);
    expect(response.headers.has("payment-response")).toBe(false);
    const { result } = await response.json();
    expect(result.structuredContent).toMatchObject({
      assessment_status: status, program_id: id, records: [], evidence: null, snapshot: null,
    });
    expect(result.content[0].text).toBe(JSON.stringify(result.structuredContent));
  }
  expect(verify).not.toHaveBeenCalled();
  expect(settle).not.toHaveBeenCalled();
  expect(offer).not.toHaveBeenCalled();
});

it("ac8 settles at most once for two valid proofs on the same purchase", async () => {
  const payment = await challenge(await post());
  const other = { ...payment, payload: { transaction: transactionFor(payment.accepted.extra.memo, "b") } };
  // Force both requests past verification before either can claim the purchase.
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  verify.mockImplementation(async () => {
    if (verify.mock.calls.length === 2) release();
    await gate;
    return { isValid: true, payer };
  });
  const both = await Promise.all([post(payment), post(other)]);
  expect(verify).toHaveBeenCalledTimes(2);
  await denied(both.find((response) => response.status === 409)!);
  expect(settle).toHaveBeenCalledTimes(1);
  expect(order(payment)?.state).toBe("paid");
  expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
});

it("ac7 default SDK discovers and pings but needs a fetch wrapper for 402", async () => {
  const client = new Client({ name: "plain-client", version: "1" });
  const offer = vi.spyOn(server.orders, "offer");
  try {
    await client.connect(new StreamableHTTPClientTransport(server.url));
    await client.ping();
    expect((await client.listTools()).tools).toHaveLength(1);
    expect(offer).not.toHaveBeenCalled();
    await expect(client.callTool(call())).rejects.toMatchObject({ code: 402 });
    expect(offer).toHaveBeenCalledTimes(1);
    expect(verify).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
  } finally {
    await client.close();
  }
});

it("ac8 refuses the mock listener outside tests", async () => {
  vi.stubEnv("NODE_ENV", "production");
  await expect(startMockHttp(mock)).rejects.toThrow("required in tests");
  expect(verify).not.toHaveBeenCalled();
  expect(settle).not.toHaveBeenCalled();
});

it("ac8 rejects paths and unknown tools without issuing an order", async () => {
  const offer = vi.spyOn(server.orders, "offer");
  for (const params of [{ ...call(), name: "other" }, {
    ...call(), arguments: { ...call().arguments, path: "private.json" },
  }]) {
    const response = await fetch(server.url, {
      method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_input" });
    expect(response.headers.has("payment-required")).toBe(false);
  }
  expect(offer).not.toHaveBeenCalled();
  expect(verify).not.toHaveBeenCalled();
  expect(settle).not.toHaveBeenCalled();
});

it("ac8 rejects a malformed proof or changed ID even for two assessed rows", async () => {
  const payment = await challenge(await post());
  await denied(await post(undefined, programId, false, { "payment-signature": "bad" }), 400);
  await denied(await post(payment, "YMN9Qj5jPNp7j14VPcML1B6xGgcPWVZUGLFU3Mnyfaf"));
  const second = await challenge(await post());
  await denied(await post({ ...second, payload: payment.payload }), 403);
  expect(verify).toHaveBeenCalledTimes(1);
  expect(settle).not.toHaveBeenCalled();
  expect(order(payment)?.state).toBe("offered");
  expect(order(second)?.state).toBe("offered");
});

it("ac8 enforces proof uniqueness across orders even if verify accepts a reused proof", async () => {
  const payment = await challenge(await post());
  expect((await post(payment)).status).toBe(200);
  const second = await challenge(await post());
  verify.mockResolvedValueOnce({ isValid: true, payer });
  await denied(await post({ ...second, payload: payment.payload }));
  expect(verify).toHaveBeenCalledTimes(2);
  expect(settle).toHaveBeenCalledTimes(1);
  expect(order(payment)?.state).toBe("paid");
  expect(order(second)?.state).toBe("offered");
});

it("ac8 never settles after verify timeout or expiry during verification", async () => {
  const payment = await challenge(await post());
  verify.mockImplementationOnce(() => new Promise<never>(() => {}));
  const response = await post(payment);
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: "service_unavailable" });
  expect(response.headers.has("payment-response")).toBe(false);
  verify.mockImplementationOnce(async () => {
    now = 60_000;
    return { isValid: true, payer };
  });
  await denied(await post(payment));
  expect(verify).toHaveBeenCalledTimes(2);
  expect(settle).not.toHaveBeenCalled();
  expect(order(payment)?.state).toBe("offered");
});

// Capture the operator's LOCAL_DIR before beforeEach switches the reader to fixtures.
const repo = fileURLToPath(new URL("../../", import.meta.url));
const configuredRoot = process.env.LOCAL_DIR || "local";

async function scratch(base = configuredRoot) {
  const target = resolve(repo, base, "pr23");
  const subpath = relative(resolve(repo, "local"), target);
  const parts = subpath.split(sep);
  if (isAbsolute(subpath) || parts.some((name) => !/^[a-z0-9_-]+$/i.test(name) || /^secrets$/i.test(name))) {
    throw new Error("Test storage must be under the checkout's ignored local directory");
  }
  let root = repo;
  for (const part of ["local", ...parts]) {
    root = join(root, part);
    await mkdir(root, { recursive: true });
    if ((await lstat(root)).isSymbolicLink()) throw new Error("Linked test directory");
  }
  return mkdtemp(join(root, "x402-"));
}

it("ac8 isolates test storage under a custom LOCAL_DIR", async () => {
  const custom = resolve(repo, configuredRoot, "test-x402");
  const dir = await scratch(custom);
  try {
    expect(relative(custom, dir).split(sep)[0]).toBe("pr23");
    await expect(scratch("mcp/test/fixtures")).rejects.toThrow("ignored local");
  } finally {
    await rmdir(dir);
  }
});

it("ac8 rejects stale quotes and uses only the lookup captured before settle", async () => {
  const dir = await scratch();
  const data = join(dir, "data");
  await mkdir(data);
  const file = join(data, "program_risk.json");
  const raw = JSON.parse(await readFile(new URL("./fixtures/data/program_risk.json", import.meta.url), "utf8"));
  vi.stubEnv("LOCAL_DIR", dir);
  try {
    raw.snapshot.snapshot_id = null;
    await writeFile(file, JSON.stringify(raw));
    const stale = await challenge(await post());
    raw.programs[programId].risk = 0;
    await writeFile(file, JSON.stringify(raw));
    await denied(await post(stale));
    expect(order(stale)?.state).toBe("offered");
    expect(verify).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
    const current = await challenge(await post());
    settle.mockImplementationOnce(async () => {
      await writeFile(file, "broken");
      return receiptFor(current);
    });
    const paid = await post(current);
    expect(paid.status).toBe(200);
    expect((await paid.json()).result.structuredContent.records[0].risk).toBe(0);
    expect(order(current)?.state).toBe("paid");
    expect(verify).toHaveBeenCalledTimes(1);
    expect(settle).toHaveBeenCalledTimes(1);
  } finally {
    await unlink(file);
    await rmdir(data);
    await rmdir(dir);
  }
});

it.each(["paid", "timeout", "interrupted"])("ac8 reopens SQLite after %s without charging twice", async (mode) => {
  const dir = await scratch();
  const path = join(dir, "orders.sqlite");
  const port = Number(server.url.port);
  async function restart() {
    await server.close();
    server = await startMockHttp({ ...mock, now: () => now }, { path, port });
  }
  await restart();
  const key = { "idempotency-key": randomBytes(32).toString("hex") };
  try {
    const payment = await challenge(await post(undefined, programId, false, key));
    expect(await challenge(await post(undefined, programId, false, key))).toEqual(payment);
    if (mode === "paid") {
      // Drop the client connection while settlement is in flight.
      const controller = new AbortController();
      let release!: () => void;
      const resumed = new Promise<void>((resolve) => { release = resolve; });
      settle.mockImplementationOnce(async () => {
        controller.abort();
        await resumed;
        return receiptFor(payment);
      });
      await expect(post(payment, programId, false, key, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
      release();
      await vi.waitFor(() => expect(order(payment)?.state).toBe("paid"));
    } else if (mode === "timeout") {
      settle.mockImplementationOnce(() => new Promise<never>(() => {}));
      const response = await post(payment, programId, false, key);
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: "service_unavailable" });
      expect(order(payment)?.state).toBe("reconcile");
    } else {
      // Simulate a crash between the durable claim and the final receipt write.
      expect(server.orders.claim(order(payment)!.id, "interrupted-proof", now)).toBe(true);
      expect(order(payment)?.state).toBe("settling");
    }
    await restart();
    await denied(await post(payment));
    await denied(await post(payment, programId, false, { "idempotency-key": "0".repeat(64) }));
    await denied(await post(undefined, programId, false, key));
    const retry = await post(payment, programId, false, key);
    if (mode === "paid") {
      expect(retry.status).toBe(200);
      expect(decodePaymentResponseHeader(retry.headers.get("payment-response")!)).toEqual(receiptFor(payment));
      expect((await retry.json()).result.structuredContent).toEqual(await queryProgramRisk(programId));
      const stored = order(payment)!;
      expect(stored.state).toBe("paid");
      expect(stored.proof).toMatch(/^[a-f0-9]{64}$/);
      expect(stored.recovery).toMatch(/^[a-f0-9]{64}$/);
      const serialized = JSON.stringify(stored);
      for (const privateValue of [payment.payload.transaction, key["idempotency-key"], programId, "records"]) {
        expect(serialized.includes(privateValue)).toBe(false);
      }
      now = 60_000;
      await denied(await post(payment, programId, false, key));
    } else {
      await denied(retry);
      expect(order(payment)?.state).toBe("reconcile");
    }
    expect(verify).toHaveBeenCalledTimes(mode === "interrupted" ? 0 : 1);
    expect(settle).toHaveBeenCalledTimes(mode === "interrupted" ? 0 : 1);
  } finally {
    await server.close();
    server = await startMockHttp(mock);
    await unlink(path);
    await rmdir(dir);
  }
}, 15000);

it("ac8 late settlement after timeout stays unresolved and blocks another proof", async () => {
  const payment = await challenge(await post());
  let finish!: (receipt: SettleResponse) => void;
  settle.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const response = await post(payment);
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: "service_unavailable" });
  finish(receiptFor(payment));
  await denied(await post({ ...payment, payload: { transaction: transactionFor(payment.accepted.extra.memo, "b") } }));
  expect(order(payment)).toMatchObject({ state: "reconcile", receipt: null });
  expect(verify).toHaveBeenCalledTimes(1);
  expect(settle).toHaveBeenCalledTimes(1);
});

it("ac8 refuses a proof if its original database is missing", async () => {
  const payment = await challenge(await post());
  const port = Number(server.url.port);
  await server.close();
  server = await startMockHttp(mock, { path: ":memory:", port });
  await denied(await post(payment));
  expect(order(payment)).toBeUndefined();
  expect(verify).not.toHaveBeenCalled();
  expect(settle).not.toHaveBeenCalled();
});

it.each(["locked", "write failure"])("ac8 fails closed when SQLite reports %s", async (fault) => {
  const dir = await scratch();
  const path = join(dir, "orders.sqlite");
  const port = Number(server.url.port);
  const restart = async () => {
    await server.close();
    server = await startMockHttp({ ...mock, now: () => now }, { path, port });
  };
  await restart();
  try {
    const payment = await challenge(await post());
    const db = new DatabaseSync(path);
    try {
      if (fault === "locked") {
        db.exec("BEGIN EXCLUSIVE");
      } else {
        db.exec(`CREATE TRIGGER fail_receipt BEFORE UPDATE OF receipt ON orders
          WHEN NEW.state='paid' BEGIN SELECT RAISE(ABORT,'private storage error'); END;`);
      }
      const response = await post(payment);
      expect(response.status).toBe(503);
      expect(response.headers.has("payment-response")).toBe(false);
      expect(response.headers.has("payment-required")).toBe(false);
      expect(await response.json()).toEqual({ error: "service_unavailable" });
    } finally {
      db.close();
    }
    if (fault === "locked") {
      expect(order(payment)?.state).toBe("offered");
      expect(verify).not.toHaveBeenCalled();
      expect(settle).not.toHaveBeenCalled();
    } else {
      expect(order(payment)).toMatchObject({ state: "settling", receipt: null });
      await denied(await post(payment));
      await restart();
      expect(order(payment)).toMatchObject({ state: "reconcile", receipt: null });
      await denied(await post(payment));
      expect(verify).toHaveBeenCalledTimes(1);
      expect(settle).toHaveBeenCalledTimes(1);
    }
  } finally {
    await server.close();
    server = await startMockHttp(mock);
    await unlink(path);
    await rmdir(dir);
  }
});

it("ac8 denies recovery after a paid snapshot changes, without another settlement", async () => {
  const dir = await scratch();
  const data = join(dir, "data");
  await mkdir(data);
  const file = join(data, "program_risk.json");
  const raw = await readFile(new URL("./fixtures/data/program_risk.json", import.meta.url), "utf8");
  vi.stubEnv("LOCAL_DIR", dir);
  const key = { "idempotency-key": randomBytes(32).toString("hex") };
  try {
    await writeFile(file, raw);
    const payment = await challenge(await post(undefined, programId, false, key));
    const paid = await post(payment, programId, false, key);
    expect(paid.status).toBe(200);
    expect((await paid.json()).result.structuredContent).toEqual(await queryProgramRisk(programId));
    const changed = JSON.parse(raw);
    changed.programs[programId].risk = 0;
    await writeFile(file, JSON.stringify(changed));
    await denied(await post(payment, programId, false, key));
    await denied(await post(undefined, programId, false, key));
    expect(order(payment)?.state).toBe("paid");
    expect(verify).toHaveBeenCalledTimes(1);
    expect(settle).toHaveBeenCalledTimes(1);
  } finally {
    await unlink(file);
    await rmdir(data);
    await rmdir(dir);
  }
});

it("ac8 closes the database if recovery cannot initialize", async () => {
  const dir = await scratch();
  const path = join(dir, "incompatible.sqlite");
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE orders (incompatible TEXT)");
  db.close();
  const close = vi.spyOn(DatabaseSync.prototype, "close");
  try {
    await expect(startMockHttp(mock, { path })).rejects.toThrow("no such column");
    expect(close).toHaveBeenCalledTimes(1);
    expect(verify).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
  } finally {
    close.mockRestore();
    await unlink(path);
    await rmdir(dir);
  }
});
