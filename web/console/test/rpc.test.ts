import { describe, expect, it } from "vitest";
import {
  BlockedMethodError,
  CreditBudgetError,
  CreditMeter,
  MemoryStore,
  assertNoApiKey,
  createCountedRpc,
  creditPrice,
} from "@/lib/rpc";
import { fakeChain } from "./helpers";

const NOW = () => new Date("2026-12-18T12:00:00Z");

describe("CreditMeter", () => {
  it("trừ credit theo bảng giá Helius", () => {
    expect(creditPrice("getMultipleAccounts")).toBe(1);
    expect(creditPrice("getProgramAccountsV2")).toBe(1);
    expect(creditPrice("getProgramAccounts")).toBe(10);
  });

  it("dừng ở 80% ngân sách, không gửi lời gọi vượt mức", () => {
    const meter = new CreditMeter({ name: "t", budget: 10, store: new MemoryStore(), now: NOW });
    for (let i = 0; i < 8; i++) meter.charge("getMultipleAccounts");
    expect(meter.usage()).toMatchObject({ used: 8, limit: 8, calls: 8 });
    expect(() => meter.charge("getMultipleAccounts")).toThrow(CreditBudgetError);
    expect(meter.usage().used).toBe(8);
  });

  it("chặn getProgramAccounts bản cũ", () => {
    const meter = new CreditMeter({ name: "t", budget: 1000, store: new MemoryStore(), now: NOW });
    expect(() => meter.charge("getProgramAccounts")).toThrow(BlockedMethodError);
    expect(meter.usage().used).toBe(0);
  });

  it("đếm theo tháng và lưu vào kho (localStorage trong trình duyệt)", () => {
    const store = new MemoryStore();
    let now = new Date("2026-12-31T23:00:00Z");
    const meter = new CreditMeter({ name: "t", budget: 100, store, now: () => now });
    meter.charge("getAccountInfo");
    expect(new CreditMeter({ name: "t", budget: 100, store, now: () => now }).usage().used).toBe(1);
    now = new Date("2027-01-01T01:00:00Z");
    expect(meter.usage()).toMatchObject({ month: "2027-01", used: 0 });
  });
});

describe("RPC có đếm", () => {
  it("mọi lời gọi qua @solana/kit đều bị trừ credit trước khi gửi", async () => {
    const meter = new CreditMeter({ name: "t", budget: 3, store: new MemoryStore(), now: NOW });
    const chain = fakeChain({});
    const rpc = createCountedRpc("http://fake.invalid", meter, chain.transport);
    await rpc.getMultipleAccounts([], { encoding: "base64" }).send();
    await rpc.getMultipleAccounts([], { encoding: "base64" }).send();
    expect(meter.usage().used).toBe(2);
    // 80% của 3 là 2: lời gọi thứ ba bị chặn trước khi tới transport.
    await expect(rpc.getMultipleAccounts([], { encoding: "base64" }).send()).rejects.toThrow(CreditBudgetError);
    expect(chain.calls).toHaveLength(2);
  });

  it("từ chối URL có api-key", () => {
    expect(() => assertNoApiKey("https://mainnet.helius-rpc.com/?api-key=abc")).toThrow();
    expect(assertNoApiKey("https://api.devnet.solana.com")).toBe("https://api.devnet.solana.com");
  });
});
