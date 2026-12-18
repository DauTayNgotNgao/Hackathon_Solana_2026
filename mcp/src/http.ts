import { Orders } from "./orders.js";
import { authorize, type MockPayment } from "./payment.js";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, JSONRPCMessageSchema, SUPPORTED_PROTOCOL_VERSIONS } from "@modelcontextprotocol/sdk/types.js";
import { createRiskServer, lookupTool } from "./tool.js";
import type { ProgramRisk } from "./program-risk.js";

function reject(response: ServerResponse, status: number, error: string) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify({ error }));
}

async function handle(request: IncomingMessage, response: ServerResponse, url: URL, mock: MockPayment, orders: Orders) {
  response.setHeader("Cache-Control", "no-store");
  if (request.headers.host !== url.host || (request.headers.origin && request.headers.origin !== url.origin)) {
    return reject(response, 403, "forbidden");
  }
  if (request.url !== url.pathname || request.method !== "POST") {
    return reject(response, 405, "post_only");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 65536) return reject(response, 413, "request_too_large");
    chunks.push(chunk);
  }

  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return reject(response, 400, "invalid_json");
  }
  if (!["initialize", "notifications/initialized", "tools/list", "tools/call", "ping"].includes(body?.method)) {
    return reject(response, 400, "unsupported_request");
  }

  let result: ProgramRisk | undefined;
  if (body.method === "tools/call") {
    // Reject transport errors before making any settlement attempt.
    const accept = request.headers.accept;
    if (!accept?.includes("application/json") || !accept.includes("text/event-stream")) {
      return reject(response, 406, "invalid_accept");
    }
    if (request.headers["content-type"]?.split(";")[0].trim() !== "application/json") {
      return reject(response, 415, "invalid_content_type");
    }
    const version = request.headers["mcp-protocol-version"];
    if (version !== undefined && (typeof version !== "string" || !SUPPORTED_PROTOCOL_VERSIONS.includes(version))) {
      return reject(response, 400, "unsupported_protocol");
    }
    const call = CallToolRequestSchema.safeParse(body);
    if (!call.success || !JSONRPCMessageSchema.safeParse(body).success || !["number", "string"].includes(typeof body.id)) {
      return reject(response, 400, "invalid_call");
    }
    const lookup = await lookupTool(call.data.params);
    result = lookup.risk;
    if (!result.program_id) return reject(response, 400, "invalid_input");
    if (!result.snapshot) return reject(response, 503, result.assessment_status);

    if (result.assessment_status !== "assessed") {
      // Free status only. Incomplete rows can still contain a score.
      result = { ...result, snapshot: null, evidence: null, records: [] };
    } else {
      if (!lookup.digest || result.records.length !== 1) return reject(response, 503, "invalid_snapshot");
      const decision = await authorize({
        url, programId: result.program_id, digest: lookup.digest,
        signature: request.headers["payment-signature"]?.toString(),
        recoveryKey: request.headers["idempotency-key"]?.toString(),
      }, mock, orders);
      if (decision.status === 402) {
        response.setHeader("PAYMENT-REQUIRED", decision.challenge);
        return reject(response, 402, "payment_required");
      }
      if (decision.status !== 200) return reject(response, decision.status, decision.error);
      if (response.destroyed) return;
      response.setHeader("PAYMENT-RESPONSE", decision.receipt);
    }
  }

  // The HTTP handler can release only the result checked for this request.
  const server = createRiskServer(async () => {
    if (!result) throw new Error("No verified result");
    return result;
  });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  response.once("close", () => void server.close());
  await server.connect(transport);
  await transport.handleRequest(request, response, body);
}

export async function startMockHttp(mock?: MockPayment, storage?: { path: string; port?: number }) {
  if (process.env.NODE_ENV !== "test" || process.env.VITEST !== "true" || mock?.mode !== "offline-fixture"
      || typeof mock.verify !== "function" || typeof mock.settle !== "function") {
    throw new Error("Mock verifier required in tests");
  }
  const orders = new Orders(storage?.path);
  const listener = createServer((request, response) => {
    void handle(request, response, url, mock, orders).catch(() => {
      if (!response.headersSent) reject(response, 503, "service_unavailable");
      else response.destroy();
    });
  });
  listener.listen(storage?.port ?? 0, "127.0.0.1");
  try {
    await once(listener, "listening");
  } catch (error) {
    orders.close();
    throw error;
  }
  const address = listener.address();
  if (!address || typeof address === "string") throw new Error("Missing loopback address");
  const url = new URL(`http://127.0.0.1:${address.port}/mcp`);
  return { url, orders, close: async () => {
    await listener[Symbol.asyncDispose]();
    orders.close();
  } };
}
