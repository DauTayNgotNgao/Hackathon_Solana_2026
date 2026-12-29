import { getAddressDecoder } from "@solana/kit";
import { expect, it } from "vitest";
import { MeteredRpc, type CreditStore } from "../src/rpc.js";

function accounts(group: number) {
  return Array.from({ length: 100 }, (_, index) => {
    const bytes = new Uint8Array(32);
    bytes.set([group, index]);
    return getAddressDecoder().decode(bytes);
  });
}

it("AC9 models 100 Guards over 30 days with batched RPC, new proposals, buffers and retries", async () => {
  const guards = accounts(1);
  const pending = accounts(2);
  const programs = accounts(3);
  const mints = accounts(4);
  const proposals = accounts(5);
  const buffers = accounts(6);
  const start = Date.UTC(2026, 3, 1);
  let now = start;
  let used = 0;
  let attempts = 0;
  let retries = 0;
  let failOnce = false;
  const ledger: CreditStore = {
    reserve(month, others, price, budget) {
      if (month !== "2026-04" || others + used + price > budget * 0.8) throw new Error("Invalid reservation");
      used += price;
    },
  };
  const rpc = new MeteredRpc({
    credit_budget_monthly: 1_000_000, prices: { getMultipleAccounts: 1 },
    retries: 1, timeout_ms: 1000, backoff_ms: 10,
  }, ledger, () => 0, async (keys) => {
    attempts++;
    if (keys.length > 100 || used !== attempts) throw new Error("Invalid batch or missing reservation");
    if (failOnce) {
      failOnce = false;
      throw new Error("Simulated temporary outage");
    }
    return keys;
  }, {
    now: () => now,
    sleep: async (delay) => {
      now += delay;
      retries++;
    },
  });

  const pollsPerDay = 24 * 60 / 2;
  for (let day = 0; day < 30; day++) {
    for (let poll = 0; poll < pollsPerDay; poll++) {
      now = start + (day * pollsPerDay + poll) * 120_000;
      failOnce = poll === 0;
      await rpc.getMultipleAccounts(guards);
      await rpc.getMultipleAccounts(pending);
      if (poll % 10 === 0) {
        await rpc.getMultipleAccounts(programs, { offset: 0, length: 45 });
        await rpc.getMultipleAccounts(mints);
      }
      if (poll === 0) {
        await rpc.getMultipleAccounts([proposals[day]]);
        await rpc.getMultipleAccounts([buffers[day]]);
      }
    }
  }
  expect({ attempts, used, retries }).toEqual({ attempts: 47610, used: 47610, retries: 30 });
  expect(used).toBeLessThan(50_000);
}, 30_000);
