import type { Address } from "@solana/kit";
import { validateSettings, type Settings } from "./config.js";

export class RpcUnavailable extends Error {}
export class RpcQuota extends Error {}
export class UsageUnavailable extends Error {}

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const systemClock: Clock = {
  now: Date.now,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

export interface CreditStore {
  reserve(month: string, others: number, cost: number, budget: number): void;
}

export type Slice = { offset: number; length: number };
export type AccountTransport<T> = (
  addresses: readonly Address[], signal: AbortSignal, slice?: Slice,
) => Promise<readonly T[]>;

export class MeteredRpc<T> {
  constructor(
    private readonly settings: Settings,
    private readonly ledger: CreditStore,
    private readonly externalUsage: (month: string) => number | undefined,
    private readonly transport: AccountTransport<T>,
    private readonly clock: Clock = systemClock,
  ) {
    validateSettings(settings);
    this.settings = { ...settings, prices: { ...settings.prices } };
  }

  async getMultipleAccounts(addresses: readonly Address[], slice?: Slice): Promise<T[]> {
    const result: T[] = [];
    for (let start = 0; start < addresses.length; start += 100) {
      const batch = addresses.slice(start, start + 100);
      result.push(...await this.request(batch, slice));
    }
    return result;
  }

  private async request(batch: Address[], slice?: Slice): Promise<readonly T[]> {
    const { prices, credit_budget_monthly, retries, timeout_ms, backoff_ms } = this.settings;
    for (let attempt = 0; ; attempt++) {
      const month = new Date(this.clock.now()).toISOString().slice(0, 7);
      const others = this.externalUsage(month);
      if (others === undefined) throw new UsageUnavailable("Shared usage unavailable");
      this.ledger.reserve(month, others, prices.getMultipleAccounts, credit_budget_monthly);

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeout_ms);
      try {
        const expired = new Promise<never>((_, reject) => {
          controller.signal.addEventListener("abort", () => reject(new Error("Timeout")), { once: true });
        });
        const response = await Promise.race([this.transport(batch, controller.signal, slice), expired]);
        if (response.length !== batch.length) throw new Error("Incomplete RPC response");
        return response;
      } catch (error) {
        if (error instanceof RpcQuota) throw error;
        if (attempt >= retries) throw new RpcUnavailable("RPC attempts exhausted");
      } finally {
        clearTimeout(timeout);
      }
      await this.clock.sleep(Math.min(30_000, backoff_ms * 2 ** attempt));
    }
  }
}
