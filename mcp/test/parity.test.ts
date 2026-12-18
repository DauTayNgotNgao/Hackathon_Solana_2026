import "./loopback.js";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { decodePaymentRequiredHeader, decodePaymentResponseHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import { expect, it, vi } from "vitest";
import { startMockHttp } from "../src/http.js";
import { facilitator, receiptFor, transactionFor } from "./fake-facilitator.js";

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const local = process.env.P6_SAMPLE_DIR || path("./fixtures/");
const fixture = process.env.P6_SAMPLE_DIR === undefined;

it.each(["../../", "../"])("ac5–8 compares JSON, stdio and HTTP from %s", async (workingDir) => {
  const raw = JSON.parse(await readFile(join(local, "data", "program_risk.json"), "utf8"));
  expect(raw.version).toBe(1);
  const ids = Object.keys(raw.programs);
  expect(ids.length).toBeGreaterThan(0);
  expect(ids.length).toBeLessThanOrEqual(100);
  const mock = facilitator();
  const client = new Client({ name: "offline-parity", version: "1" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--permission", "--allow-fs-read=*", "--import", new URL("./offline.mjs", import.meta.url).href,
      path("../dist/server.js")],
    cwd: path(workingDir), env: { LOCAL_DIR: local }, stderr: "pipe",
  });
  vi.stubEnv("LOCAL_DIR", local);
  let paid = 0;
  let server: Awaited<ReturnType<typeof startMockHttp>> | undefined;
  const params = (program_id: string) => ({ name: "check_program_risk", arguments: { program_id } });
  try {
    await client.connect(transport);
    const baseline = await client.callTool(params(ids[0]));
    expect(baseline.isError).toBe(false);
    server = await startMockHttp(mock);
    for (const [index, id] of ids.entries()) {
      const row = raw.programs[id];
      const result = await client.callTool(params(id));
      expect(result.isError).toBe(false);
      if (!result.structuredContent || typeof result.structuredContent !== "object") throw new Error("No stdio result");
      if (!index) expect(result).toEqual(baseline);
      expect(result.structuredContent).toMatchObject({
        program_id: id, assessment_status: row.assessment_status, missing_reasons: row.missing_reasons ?? [],
        snapshot: raw.snapshot, evidence: row.evidence,
        records: [{ target: id, risk: row.risk ?? null, tier: row.tier ?? null }],
      });
      const body = JSON.stringify({ jsonrpc: "2.0", id: index + 1, method: "tools/call", params: params(id) });
      const headers = new Headers({ "Content-Type": "application/json", Accept: "application/json, text/event-stream" });
      const request = { method: "POST", headers, body };
      let response = await fetch(server.url, request);
      expect(mock.verify).toHaveBeenCalledTimes(paid);
      expect(mock.settle).toHaveBeenCalledTimes(paid);
      if (row.assessment_status === "assessed") {
        expect(response.status).toBe(402);
        expect(await response.json()).toEqual({ error: "payment_required" });
        const { resource, accepts } = decodePaymentRequiredHeader(response.headers.get("payment-required")!);
        expect(resource.url).toBe(server.url.href);
        const accepted = accepts[0];
        const memo = String(accepted.extra.memo);
        const order = () => server!.orders.find(memo.slice(5));
        expect(order()?.state).toBe("offered");
        const proof = { x402Version: 2, resource, accepted, payload: { transaction: transactionFor(memo) } };
        headers.set("payment-signature", encodePaymentSignatureHeader(proof));
        response = await fetch(server.url, request);
        expect(response.status).toBe(200);
        expect(decodePaymentResponseHeader(response.headers.get("payment-response")!)).toEqual(receiptFor(proof));
        expect((await response.json()).result).toEqual(result);
        expect(order()?.state).toBe("paid");
        paid++;
      } else {
        expect(response.status).toBe(200);
        expect(response.headers.has("payment-required")).toBe(false);
        expect(response.headers.has("payment-response")).toBe(false);
        const free = (await response.json()).result;
        expect(free.structuredContent).toEqual({
          ...result.structuredContent, records: [], evidence: null, snapshot: null,
        });
        expect(free.content[0].text).toBe(JSON.stringify(free.structuredContent));
      }
      expect(mock.verify).toHaveBeenCalledTimes(paid);
      expect(mock.settle).toHaveBeenCalledTimes(paid);
    }
    expect(await client.callTool(params(ids[0]))).toEqual(baseline);
    expect(mock.settle).toHaveBeenCalledTimes(paid);
    if (fixture) expect(paid).toBe(2);
    console.log({ workingDir, checked: ids.length, paid, free: ids.length - paid });
  } finally {
    await server?.close();
    await client.close();
    vi.unstubAllEnvs();
  }
}, 30000);
