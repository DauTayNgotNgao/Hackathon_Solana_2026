import { createHash } from "node:crypto";
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader, encodePaymentResponseHeader } from "@x402/core/http";
import type { PaymentPayload, PaymentRequirements, VerifyResponse, SettleResponse } from "@x402/core/types";
import bs58 from "bs58";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import { isDeepStrictEqual } from "node:util";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, JSONRPCMessageSchema, SUPPORTED_PROTOCOL_VERSIONS } from "@modelcontextprotocol/sdk/types.js";
import { createRiskServer, lookupTool } from "./tool.js";
import type { ProgramRisk } from "./program-risk.js";

const network = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";
const asset = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";

export interface MockPayment {
  payTo: string;
  amount: string;
  feePayer: string;
  timeoutMs?: number;
  verify(payment: PaymentPayload, terms: PaymentRequirements): Promise<VerifyResponse>;
  settle(payment: PaymentPayload, terms: PaymentRequirements): Promise<SettleResponse>;
}

function proof(header: string | undefined, resource: object, terms: PaymentRequirements) {
  if (!header) return;
  try {
    const payment = decodePaymentSignatureHeader(header);
    const tx = payment.payload.transaction;
    if (payment.x402Version !== 2 || !isDeepStrictEqual(payment.resource, resource)
        || !isDeepStrictEqual(payment.accepted, terms) || typeof tx !== "string"
        || !tx || Buffer.from(tx, "base64").toString("base64") !== tx) return;
    return { payment, key: createHash("sha256").update(tx).digest("hex") };
  } catch {
    return;
  }
}

async function bounded<T>(operation: Promise<T>, ms = 3000): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([operation, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Facilitator unavailable")), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

function reject(response: ServerResponse, status: number, error: string) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify({ error }));
}

async function handle(request: IncomingMessage, response: ServerResponse, url: URL, mock: MockPayment, used: Set<string>) {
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
      const resource = { url: url.href, mimeType: "application/json", description: "check_program_risk" };
      const terms: PaymentRequirements = {
        scheme: "exact", network, asset, payTo: mock.payTo, amount: mock.amount,
        maxTimeoutSeconds: 60, extra: { feePayer: mock.feePayer, memo: "risk:" + result.program_id },
      };
      const required = () => {
        response.setHeader("PAYMENT-REQUIRED", encodePaymentRequiredHeader({ x402Version: 2, resource, accepts: [terms] }));
        return reject(response, 402, "payment_required");
      };
      const offered = proof(request.headers["payment-signature"]?.toString(), resource, terms);
      if (!offered || used.has(offered.key)) return required();
      const { payment, key } = offered;
      const verified = await bounded(mock.verify(payment, terms), mock.timeoutMs);
      if (verified.isValid !== true || used.has(key)) return required();
      // Atomic within this loopback listener. Keep the claim even on ambiguous settlement.
      used.add(key);
      const receipt = await bounded(mock.settle(payment, terms), mock.timeoutMs);
      if (receipt.success !== true || receipt.network !== network || receipt.errorReason
          || (receipt.amount !== undefined && receipt.amount !== terms.amount)
          || (verified.payer && receipt.payer !== verified.payer)
          || typeof receipt.transaction !== "string" || !receipt.transaction.trim()) {
        return reject(response, 503, "settlement_unconfirmed");
      }
      response.setHeader("PAYMENT-RESPONSE", encodePaymentResponseHeader({
        success: true, network, transaction: receipt.transaction, payer: receipt.payer,
      }));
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

export async function startMockHttp(mock?: MockPayment) {
  if (typeof mock?.verify !== "function") throw new Error("Mock verifier required");
  if (typeof mock.settle !== "function" || !/^[1-9]\d*$/.test(mock.amount)
      || bs58.decode(mock.payTo).length !== 32 || bs58.decode(mock.feePayer).length !== 32) {
    throw new Error("Invalid mock terms");
  }
  const used = new Set<string>();
  const listener = createServer((request, response) => {
    void handle(request, response, url, mock, used).catch(() => {
      if (!response.headersSent) reject(response, 503, "service_unavailable");
      else response.destroy();
    });
  });
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const address = listener.address();
  if (!address || typeof address === "string") throw new Error("Missing loopback address");
  const url = new URL(`http://127.0.0.1:${address.port}/mcp`);
  return { url, close: () => listener[Symbol.asyncDispose]() };
}
