/**
 * RPC có đếm credit. Mọi lời gọi RPC của Console phải đi qua đây (web/console/CLAUDE.md, spec AC7).
 *
 * - Giá credit theo Helius gói Free: lời gọi thường 1 credit, `getProgramAccounts` bản cũ 10 (bị chặn,
 *   dùng `getProgramAccountsV2`).
 * - Mỗi endpoint có ngân sách credit/tháng. Lời gọi làm tổng vượt 80% ngân sách bị từ chối trước khi gửi.
 * - Credit được trừ trước khi gửi, kể cả khi lời gọi lỗi, vì nhà cung cấp vẫn tính.
 * - Bộ đếm lưu theo tháng (UTC) trong `localStorage` nếu có; trong test dùng kho trong bộ nhớ.
 */
import {
  createDefaultRpcTransport,
  createSolanaRpcFromTransport,
  isJsonRpcPayload,
  type RpcTransport,
} from "@solana/kit";

export const STOP_RATIO = 0.8;

/** Phương thức bị cấm: tốn nhiều credit mà có cách rẻ hơn (CLAUDE.md gốc). */
export const BLOCKED_METHODS: ReadonlySet<string> = new Set(["getProgramAccounts"]);

const PRICES: Readonly<Record<string, number>> = {
  getProgramAccounts: 10,
  getProgramAccountsV2: 1,
};

export function creditPrice(method: string): number {
  return PRICES[method] ?? 1;
}

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export class MemoryStore implements KeyValueStore {
  private readonly map = new Map<string, string>();
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
}

/** `localStorage` khi chạy trong trình duyệt, kho bộ nhớ khi không có. */
export function defaultStore(): KeyValueStore {
  try {
    if (typeof window !== "undefined" && window.localStorage) return window.localStorage;
  } catch {
    // Trình duyệt chặn storage: đếm trong bộ nhớ.
  }
  return new MemoryStore();
}

export class CreditBudgetError extends Error {
  constructor(
    readonly endpoint: string,
    readonly used: number,
    readonly budget: number,
  ) {
    super(
      `Used ${used}/${budget} credits on ${endpoint}; requests stop at ${Math.round(STOP_RATIO * 100)}% to stay within budget.`,
    );
    this.name = "CreditBudgetError";
  }
}

export class BlockedMethodError extends Error {
  constructor(readonly method: string) {
    super(`${method} is not allowed: use getProgramAccountsV2 or getMultipleAccounts.`);
    this.name = "BlockedMethodError";
  }
}

export type MeterOptions = {
  /** Tên hiển thị và khoá lưu trữ, ví dụ "lookup" hoặc "action". */
  name: string;
  /** Ngân sách credit mỗi tháng của endpoint này. */
  budget: number;
  store?: KeyValueStore;
  now?: () => Date;
};

export type Usage = { name: string; month: string; used: number; budget: number; limit: number; calls: number };

export class CreditMeter {
  readonly name: string;
  readonly budget: number;
  private readonly store: KeyValueStore;
  private readonly now: () => Date;

  constructor(options: MeterOptions) {
    if (!(options.budget > 0)) throw new Error("budget must be > 0");
    this.name = options.name;
    this.budget = options.budget;
    this.store = options.store ?? defaultStore();
    this.now = options.now ?? (() => new Date());
  }

  private key() {
    return `qe-console:credits:${this.name}:${this.now().toISOString().slice(0, 7)}`;
  }

  usage(): Usage {
    const raw = this.store.getItem(this.key());
    const saved = raw ? (JSON.parse(raw) as { used: number; calls: number }) : { used: 0, calls: 0 };
    return {
      name: this.name,
      month: this.now().toISOString().slice(0, 7),
      used: saved.used,
      calls: saved.calls,
      budget: this.budget,
      limit: Math.floor(this.budget * STOP_RATIO),
    };
  }

  /** Trừ credit cho một lời gọi; ném lỗi (không trừ) nếu bị cấm hoặc vượt 80%. */
  charge(method: string): void {
    if (BLOCKED_METHODS.has(method)) throw new BlockedMethodError(method);
    const usage = this.usage();
    const price = creditPrice(method);
    if (usage.used + price > usage.limit) throw new CreditBudgetError(this.name, usage.used, this.budget);
    this.store.setItem(this.key(), JSON.stringify({ used: usage.used + price, calls: usage.calls + 1 }));
  }
}

/** Bọc một transport: mỗi payload JSON-RPC (kể cả batch) bị trừ credit trước khi gửi. */
export function countedTransport(inner: RpcTransport, meter: CreditMeter): RpcTransport {
  return (async (config: Parameters<RpcTransport>[0]) => {
    const payloads = Array.isArray(config.payload) ? config.payload : [config.payload];
    for (const payload of payloads) {
      if (!isJsonRpcPayload(payload)) throw new Error("payload is not JSON-RPC");
      meter.charge(payload.method);
    }
    return inner(config);
  }) as RpcTransport;
}

export function createCountedRpc(url: string, meter: CreditMeter, transport?: RpcTransport) {
  assertNoApiKey(url);
  return createSolanaRpcFromTransport(countedTransport(transport ?? createDefaultRpcTransport({ url }), meter));
}

export type CountedRpc = ReturnType<typeof createCountedRpc>;

/** api.mainnet-beta.solana.com trả 403 cho mọi yêu cầu có header Origin, tức là từ trình duyệt. */
export const LOOKUP_RPC_URL = process.env.NEXT_PUBLIC_LOOKUP_RPC || "https://solana-rpc.publicnode.com";
export const ACTION_RPC_URL = process.env.NEXT_PUBLIC_ACTION_RPC || "https://api.devnet.solana.com";

/** RPC công khai không tính credit nhưng giới hạn tốc độ; vẫn đặt trần để một phiên không gọi vô hạn. */
export const DEFAULT_BUDGET = Number(process.env.NEXT_PUBLIC_RPC_BUDGET || 2_000);

/** Từ chối URL có api-key: trang tĩnh sẽ lộ key cho mọi người xem. */
export function assertNoApiKey(url: string): string {
  if (/api[-_]?key=/i.test(url)) {
    throw new Error("The RPC URL contains an api-key: keys must not reach the browser (web/console/CLAUDE.md).");
  }
  return url;
}
