// Tìm program và mint mà một Guard đang giữ quyền, để theo dõi E11/E12 (specs/guard-watcher AC22).
// Chỉ dùng getProgramAccountsV2 (1 credit/trang, theo CLAUDE.md), dataSlice độ dài 0, giới hạn số trang.
import { address, getAddressEncoder, getBase58Decoder, type Address } from "@solana/kit";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { TOKEN_2022_PROGRAM_ADDRESS } from "@solana-program/token-2022";
import type { AlertConfig, Contact } from "./alerts.js";
import { validateSettings, type ProtectedSetting, type Settings } from "./config.js";
import { EXTENSION_ROLES, loaderV3 } from "./decode.js";
import { programDataAddress } from "./dependencies.js";
import type { MintRole, Watch } from "./monitor.js";
import { RpcQuota, RpcUnavailable, UsageUnavailable, systemClock, type Clock, type CreditStore } from "./rpc.js";

export type Filter = { memcmp: { offset: number; bytes: string } } | { dataSize: number };
export interface Page { accounts: Address[]; paginationKey: string | null }
export type PageTransport = (program: Address, filters: Filter[], paginationKey: string | undefined,
  signal: AbortSignal) => Promise<Page>;

const MAX_PAGES = 5;
const base58 = getBase58Decoder();
const key = (a: Address) => getAddressEncoder().encode(a);
const memcmp = (offset: number, ...parts: ArrayLike<number>[]): Filter =>
  ({ memcmp: { offset, bytes: base58.decode(Uint8Array.from(parts.flatMap((p) => Array.from(p)))) } });
const u32 = (n: number) => [n, 0, 0, 0];

/** JSON-RPC getProgramAccountsV2 (Helius). URL lấy từ biến môi trường, như rpcTransport. */
export function pageTransport(url: string, fetchImpl: typeof fetch = fetch): PageTransport {
  const endpoint = new URL(url);
  if (!["https:", "http:"].includes(endpoint.protocol)) throw new Error("Invalid RPC URL");
  return async (program, filters, paginationKey, signal) => {
    const config: Record<string, unknown> = {
      encoding: "base64", commitment: "confirmed", dataSlice: { offset: 0, length: 0 }, filters, limit: 1000,
    };
    if (paginationKey) config.paginationKey = paginationKey;
    const response = await fetchImpl(endpoint, {
      method: "POST", signal, headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getProgramAccountsV2", params: [program, config] }),
    });
    if (response.status === 429) throw new RpcQuota("RPC rate limited");
    if (!response.ok) throw new Error(`RPC HTTP ${response.status}`);
    const body = await response.json() as {
      error?: unknown; result?: { accounts?: { pubkey: string }[]; paginationKey?: string | null };
    };
    if (body.error || !Array.isArray(body.result?.accounts)) throw new Error("Invalid getProgramAccountsV2 response");
    return {
      accounts: body.result.accounts.map((row) => address(row.pubkey)),
      paginationKey: body.result.paginationKey ?? null,
    };
  };
}

export class Discovery {
  constructor(
    private readonly settings: Settings,
    private readonly ledger: CreditStore,
    private readonly externalUsage: (month: string) => number | undefined,
    private readonly transport: PageTransport,
    private readonly clock: Clock = systemClock,
  ) {
    validateSettings(settings);
  }

  private async page(program: Address, filters: Filter[], paginationKey?: string): Promise<Page> {
    const { credit_budget_monthly, retries, timeout_ms, backoff_ms } = this.settings;
    const price = (this.settings.prices as { getProgramAccountsV2?: number }).getProgramAccountsV2 ?? 1;
    for (let attempt = 0; ; attempt++) {
      const month = new Date(this.clock.now()).toISOString().slice(0, 7);
      const others = this.externalUsage(month);
      if (others === undefined) throw new UsageUnavailable("Shared usage unavailable");
      this.ledger.reserve(month, others, price, credit_budget_monthly);
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeout_ms);
      try {
        return await this.transport(program, filters, paginationKey, controller.signal);
      } catch (error) {
        if (error instanceof RpcQuota) throw error;
        if (attempt >= retries) throw new RpcUnavailable("RPC attempts exhausted");
      } finally {
        clearTimeout(timeout);
      }
      await this.clock.sleep(Math.min(30_000, backoff_ms * 2 ** attempt));
    }
  }

  /** Mọi account khớp bộ lọc, tối đa MAX_PAGES trang. Vượt thì báo lỗi thay vì âm thầm thiếu. */
  async all(program: Address, filters: Filter[]): Promise<Address[]> {
    const out: Address[] = [];
    let next: string | undefined;
    for (let n = 0; n < MAX_PAGES; n++) {
      const { accounts, paginationKey } = await this.page(program, filters, next);
      out.push(...accounts);
      if (!paginationKey || !accounts.length) return out;
      next = paginationKey;
    }
    throw new Error("Discovery exceeded page limit");
  }

  /**
   * Program (ProgramData có upgrade authority là Authority PDA) và mint (mint hoặc freeze authority là PDA).
   * Quyền trong extension Token-2022 nằm ở vị trí thay đổi, không lọc được bằng memcmp: khai báo trong cấu hình.
   */
  async discover(guard: Address, authority: Address, contacts: Contact[], config?: AlertConfig): Promise<Watch[]> {
    const base = { guard, expected: authority, contacts, config };
    const watches: Watch[] = [];
    const programDatas = await this.all(loaderV3, [memcmp(0, u32(3)), memcmp(12, [1], key(authority))]);
    for (const programData of programDatas) {
      const [program] = await this.all(loaderV3, [{ dataSize: 36 }, memcmp(0, u32(2)), memcmp(4, key(programData))]);
      if (program) watches.push({ ...base, role: "upgrade", target: program, programData });
    }
    for (const tokenProgram of [TOKEN_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM_ADDRESS]) {
      const size: Filter[] = tokenProgram === TOKEN_PROGRAM_ADDRESS ? [{ dataSize: 82 }] : [];
      for (const [role, offset] of [["mint", 0], ["freeze", 46]] as const) {
        for (const mint of await this.all(tokenProgram, [...size, memcmp(offset, u32(1), key(authority))])) {
          watches.push({ ...base, role, target: mint });
        }
      }
    }
    return watches;
  }
}

const ROLE_OF_AUTHORITY: Record<string, MintRole> = {
  MintTokens: "mint", FreezeAccount: "freeze", PermanentDelegate: "permanent_delegate",
  ...Object.fromEntries(Object.entries(EXTENSION_ROLES).map(([role, name]) => [name, role as MintRole])),
};

/** Watch từ danh sách `protected` trong cấu hình. `authority` là tên `TokenAuthority` của Guard (mặc định MintTokens). */
export async function configuredWatches(guard: Address, authority: Address, entries: readonly ProtectedSetting[],
  contacts: Contact[], config?: AlertConfig): Promise<Watch[]> {
  const base = { guard, expected: authority, contacts, config };
  return Promise.all(entries.map(async (entry) => {
    if ("program" in entry) {
      const program = address(entry.program);
      return { ...base, role: "upgrade" as const, target: program, programData: await programDataAddress(program) };
    }
    const role = ROLE_OF_AUTHORITY[entry.authority ?? "MintTokens"];
    if (!role) throw new Error(`Unknown token authority ${entry.authority}`);
    return { ...base, role, target: address(entry.mint) };
  }));
}

/** Gộp, bỏ trùng theo vai trò và target (khai báo tay đứng trước). */
export function mergeWatches(...lists: Watch[][]): Watch[] {
  const seen = new Map<string, Watch>();
  for (const watch of lists.flat()) {
    const id = `${watch.guard}:${watch.role}:${watch.target}`;
    if (!seen.has(id)) seen.set(id, watch);
  }
  return [...seen.values()];
}
