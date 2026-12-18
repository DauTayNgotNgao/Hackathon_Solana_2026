import { createHash } from "node:crypto";
import { vi } from "vitest";
import type { PaymentPayload, PaymentRequirements, SettleResponse } from "@x402/core/types";
import type { MockPayment } from "../src/payment.js";

export const payer = "fixture-payer";
export const transactionFor = (memo: unknown, variant = "a") =>
  Buffer.from("fixture:" + memo + ":" + variant).toString("base64");

export function receiptFor(payment: PaymentPayload): SettleResponse {
  const tx = String(payment.payload.transaction);
  return {
    success: true, network: payment.accepted.network, payer, amount: payment.accepted.amount,
    transaction: "fixture:" + createHash("sha256").update(tx).digest("hex"),
  };
}

export function facilitator() {
  const verify = vi.fn(async (payment: PaymentPayload, terms: PaymentRequirements) => ({
    isValid: ["a", "b"].some((variant) => payment.payload.transaction === transactionFor(terms.extra.memo, variant)),
    payer,
  }));
  const settle = vi.fn(async (payment: PaymentPayload) => receiptFor(payment));
  return { mode: "offline-fixture", verify, settle, timeoutMs: 150 } satisfies MockPayment;
}
