import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader, encodePaymentResponseHeader } from "@x402/core/http";
import type { PaymentPayload, PaymentRequirements, VerifyResponse, SettleResponse } from "@x402/core/types";
import type { Orders } from "./orders.js";

// Offline fixtures only. No environment settings, wallet, signer or network adapter.
const fixture = {
  scheme: "exact",
  network: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
  asset: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
  payTo: "gBxS1f6uyyGPuW5MzGBukidSb71jdsCb5fZaoSzULE5",
  amount: "1000",
  maxTimeoutSeconds: 60,
  extra: { feePayer: "1".repeat(32) },
} satisfies PaymentRequirements;

export interface MockPayment {
  mode: "offline-fixture";
  now?: () => number;
  timeoutMs?: number;
  verify(payment: PaymentPayload, terms: PaymentRequirements): Promise<VerifyResponse>;
  settle(payment: PaymentPayload, terms: PaymentRequirements): Promise<SettleResponse>;
}

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const termsFor = (id: string) => ({ ...fixture, extra: { ...fixture.extra, memo: "risk:" + id } });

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

type Decision =
  | { status: 200; receipt: string }
  | { status: 402; challenge: string }
  | { status: 400 | 403 | 409 | 503; error: string };

interface Purchase {
  url: URL;
  programId: string;
  digest: string;
  signature?: string;
  recoveryKey?: string;
}

function decode(header: string) {
  try {
    const payment = decodePaymentSignatureHeader(header);
    const tx = payment.payload.transaction;
    const memo = payment.accepted.extra.memo;
    if (payment.x402Version !== 2 || typeof tx !== "string" || !tx
        || Buffer.from(tx, "base64").toString("base64") !== tx
        || typeof memo !== "string" || !/^risk:[0-9a-f-]{36}$/.test(memo)) return;
    return { payment, id: memo.slice(5), proof: hash(tx) };
  } catch {
    return;
  }
}

export async function authorize(input: Purchase, mock: MockPayment, orders: Orders): Promise<Decision> {
  const now = mock.now ?? Date.now;
  const resource = { url: input.url.href, mimeType: "application/json", description: "check_program_risk" };
  const binding = hash(JSON.stringify([resource, input.programId, input.digest, fixture]));
  if (input.recoveryKey !== undefined && !/^[a-f0-9]{64}$/.test(input.recoveryKey)) {
    return { status: 400, error: "invalid_recovery_key" };
  }
  const recovery = input.recoveryKey ? hash(input.recoveryKey) : null;
  const conflict = { status: 409, error: "purchase_conflict" } as const;
  if (input.signature === undefined) {
    const order = orders.offer(binding, recovery, now() + fixture.maxTimeoutSeconds * 1000);
    if (order.binding !== binding || order.state !== "offered" || order.expires <= now()) return conflict;
    return { status: 402, challenge: encodePaymentRequiredHeader({
      x402Version: 2, resource, accepts: [termsFor(order.id)],
    }) };
  }

  const offered = decode(input.signature);
  if (!offered) return { status: 400, error: "invalid_proof" };
  const { payment, proof, id } = offered;
  const terms = termsFor(id);
  if (!isDeepStrictEqual(payment.resource, resource) || !isDeepStrictEqual(payment.accepted, terms)) {
    return { status: 400, error: "invalid_proof" };
  }
  const order = orders.find(id);
  if (!order || order.binding !== binding || order.recovery !== recovery || order.expires <= now()) return conflict;
  if (order.state === "paid" && recovery && order.proof === proof && order.receipt) {
    return { status: 200, receipt: order.receipt };
  }
  if (order.state !== "offered") return conflict;

  const verified = await bounded(mock.verify(payment, terms), mock.timeoutMs);
  if (verified.isValid !== true || !verified.payer) return { status: 403, error: "verification_failed" };
  if (!orders.claim(id, proof, now())) return conflict;

  // A timeout cannot cancel a submitted settlement. Preserve the claim even on exceptions.
  let receipt: string | null = null;
  try {
    const result = await bounded(mock.settle(payment, terms), mock.timeoutMs);
    if (result.success === true && result.network === terms.network && !result.errorReason
        && result.amount === terms.amount && result.payer === verified.payer
        && result.transaction === "fixture:" + proof) {
      receipt = encodePaymentResponseHeader({
        success: true, network: result.network, transaction: result.transaction,
        payer: result.payer, amount: result.amount,
      });
    }
  } finally {
    orders.finish(id, receipt);
  }
  return receipt ? { status: 200, receipt } : { status: 503, error: "settlement_unconfirmed" };
}
