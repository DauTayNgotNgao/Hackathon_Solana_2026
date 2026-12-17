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

function post(payment?: PaymentPayload, id = programId, batch = false, overrides: Record<string, string> = {}) {
  const body = { jsonrpc: "2.0", id: 1, method: "tools/call", params: call(id) };
  const headers = new Headers({ "Content-Type": "application/json", Accept: "application/json, text/event-stream" });
  for (const [key, value] of Object.entries(overrides)) headers.set(key, value);
  if (payment) headers.set("PAYMENT-SIGNATURE", encodePaymentSignatureHeader(payment));
  return fetch(server.url, { method: "POST", headers, body: JSON.stringify(batch ? [body] : body) });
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
  const transport = new StreamableHTTPClientTransport(server.url, {
    fetch: async (input, init) => {
      const response = await fetch(input, init);
      if (response.status !== 402) return response;
      const proof = await challenge(response);
      const headers = new Headers(init?.headers);
      headers.set("PAYMENT-SIGNATURE", encodePaymentSignatureHeader(proof));
      const paid = await fetch(input, { ...init, headers });
      expect(decodePaymentResponseHeader(paid.headers.get("PAYMENT-RESPONSE")!)).toEqual(receiptFor(proof));
      return paid;
    },
  });
  try {
    await client.connect(transport);
    expect((await client.listTools()).tools.map(({ name }) => name)).toEqual(["check_program_risk"]);
    expect(verify).not.toHaveBeenCalled();
    const result = await client.callTool(call());
    expect(result.structuredContent).toEqual(await queryProgramRisk(programId));
    expect(verify).toHaveBeenCalledTimes(1);
    expect(settle).toHaveBeenCalledTimes(1);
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
  const attempts = await Promise.all([post(payment), post(payment)]);
  expect(attempts.map(({ status }) => status).sort()).toEqual([200, 409]);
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
  for (const [dir, error] of [["missing", "missing_snapshot"], ["broken", "invalid_snapshot"]]) {
    vi.stubEnv("LOCAL_DIR", "mcp/test/fixtures/" + dir);
    const response = await post(payment);
    expect(response.status).toBe(503);
    expect(response.headers.has("PAYMENT-REQUIRED")).toBe(false);
    expect(await response.json()).toEqual({ error });
  }
  expect(verify).not.toHaveBeenCalled();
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
  expect(settle).toHaveBeenCalledOnce();
});

it("ac8 exposes only loopback and refuses cross-origin access", async () => {
  expect(server.url.hostname).toBe("127.0.0.1");
  const response = await fetch(server.url, { method: "POST", headers: { Origin: "https://invalid.example" } });
  expect(response.status).toBe(403);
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
});

it.each([
  ["1".repeat(32), "not_found"],
  ["US517G5965AydkZ46HS38QLi7UQiSojurfbQfKCELFx", "not_found"],
  ["4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi", "insufficient_data"],
  ["8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR", "revoked"],
])("ac8 never challenges or settles %s (%s)", async (id, status) => {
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
});

it("ac8 settles at most once for two valid proofs on the same purchase", async () => {
  const payment = await challenge(await post());
  const other = { ...payment, payload: { transaction: transactionFor(payment.accepted.extra.memo, "b") } };
  const both = await Promise.all([post(payment), post(other)]);
  expect(settle).toHaveBeenCalledTimes(1);
  expect(order(payment)?.state).toBe("paid");
  expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
});
