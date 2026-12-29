import { formatAlert, type AlertConfig } from "./alerts.js";
import { type Address } from "@solana/kit";
import { decodeMint, decodeProgramData, EXTENSION_ROLES, type Account, type ExtensionRole } from "./decode.js";
import { executionsOf } from "./diff.js";
import type { Proposal } from "./guard-fixture.js";
import { RpcQuota, RpcUnavailable, UsageUnavailable, type Clock, type MeteredRpc } from "./rpc.js";
import type { Intent, WatcherStore } from "./store.js";

type Contact = Pick<Intent, "channel" | "destination">;
export type MintRole = "mint" | "freeze" | "permanent_delegate" | ExtensionRole;
export type Watch = {
  guard: Address;
  target: Address;
  expected: Address;
  contacts: Contact[];
  config?: AlertConfig;
} & (
  | { role: "upgrade"; programData: Address }
  | { role: MintRole }
);

/** Một đề xuất đã thực thi của Guard, dùng để giải thích thay đổi trên account (E11, E12). */
export interface Execution {
  event: "E5" | "E6";
  guard: Address;
  target: Address;
  action: string;
  verified: boolean;
  index?: bigint;
  slot?: bigint;
  /** Với SetTokenAuthority: tên `TokenAuthority` của Guard. */
  authorityType?: string;
  /** Với SetProgramAuthority/SetTokenAuthority: authority mới (null là bỏ quyền). */
  newAuthority?: Address | null;
}

const MINT_ROLE_OF: Record<string, MintRole> = {
  MintTokens: "mint", FreezeAccount: "freeze", PermanentDelegate: "permanent_delegate",
  ...Object.fromEntries(Object.entries(EXTENSION_ROLES).map(([role, name]) => [name, role as ExtensionRole])),
};

/** Nhật ký thực thi của Guard (từ snapshot) thành danh sách Execution. Account đọc từ chain nên verified. */
export function executionsFromLog(proposals: readonly Proposal[]): Execution[] {
  return proposals.map((p) => {
    const params = p.action.params as Record<string, unknown>;
    return {
      event: p.fast_track ? "E6" : "E5", guard: p.guard, action: p.action.name, verified: true, index: p.index,
      target: (params.program ?? params.mint) as Address,
      authorityType: params.authority_type as string | undefined,
      newAuthority: (params.new_authority ?? null) as Address | null,
    };
  });
}

interface State {
  expected: Address;
  authority: Address | null;
  slot?: string;
  revision: number;
  /** Lần thực thi đã dùng để giải thích một thay đổi: mỗi lần chỉ giải thích được một thay đổi. */
  used?: string[];
  /** Quyền đã rời Guard bằng một đề xuất hợp lệ: thôi theo dõi target này. */
  released?: boolean;
}

type Storage = Pick<WatcherStore, "snapshot" | "save">;

const executionKey = (e: Execution) => `${e.guard}:${e.index ?? e.slot ?? ""}:${e.action}:${e.target}`;

function previousState(store: Storage, watch: Watch): State | undefined {
  const raw = store.snapshot(watch.guard, `${watch.role}:${watch.target}`);
  return typeof raw === "string" ? JSON.parse(raw) : undefined;
}

function evaluate(store: Storage, watch: Watch, account: Account, executions: readonly Execution[]) {
  const { guard, target, expected, role } = watch;
  const subject = `${role}:${target}`;
  const previous = previousState(store, watch);
  if (previous?.released) return "released";
  let observed: { authority: Address | null; slot?: bigint };
  if (role === "upgrade") observed = decodeProgramData(account);
  else {
    const mint = decodeMint(account);
    observed = { authority: role in EXTENSION_ROLES ? mint.extensions[role as ExtensionRole] ?? null : mint[role as "mint"] };
  }
  const slot = observed.slot;
  const priorSlot = previous?.slot === undefined ? undefined : BigInt(previous.slot);
  if (slot !== undefined && priorSlot !== undefined && slot < priorSlot) return "stale";

  const used = new Set(previous?.used ?? []);
  const fits = (e: Execution) => (e.event === "E5" || e.event === "E6") && e.verified &&
    e.guard === guard && e.target === target && !used.has(executionKey(e));
  const events: Intent[] = [];
  const revision = (previous?.revision ?? 0) + 1;
  function alert(event: string, detail: string) {
    for (const contact of watch.contacts) {
      events.push({
        ...contact, subject: `transition:${subject}:${revision}`, event, reminder: "initial",
        message: formatAlert(guard, event, "Khẩn cấp", "initial", watch.config, undefined, undefined, `${subject} ${detail}`),
      });
    }
  }
  function save(extra: Partial<State> = {}) {
    const state: State = { expected, authority: observed.authority, slot: slot?.toString(), revision,
      used: [...used].slice(-100), ...extra };
    store.save(guard, subject, JSON.stringify(state), events);
  }

  if (observed.authority !== expected && (observed.authority !== previous?.authority || previous?.expected !== expected)) {
    // Quyền rời Authority PDA qua đúng một đề xuất đã thực thi của Guard: hợp lệ, không báo, thôi theo dõi.
    const legit = executions.find((e) => fits(e) && (e.newAuthority ?? null) === observed.authority &&
      (role === "upgrade" ? e.action === "SetProgramAuthority"
        : e.action === "SetTokenAuthority" && MINT_ROLE_OF[e.authorityType ?? ""] === role));
    if (legit) {
      used.add(executionKey(legit));
      save({ released: true });
      return "released";
    }
    alert("E11", `PDA dự kiến ${expected}, authority quan sát ${observed.authority ?? "None"}`);
  }

  let correlation = "unchanged";
  if (!previous || (slot !== undefined && priorSlot === undefined)) correlation = "baseline";
  else if (slot !== undefined && priorSlot !== undefined && slot > priorSlot) {
    // AC16 (sửa 28/12/2026): Proposal không lưu slot, nên khớp với một UpgradeProgram đã thực thi đúng Guard và
    // program mà chưa dùng để giải thích lần nâng cấp nào trước đó.
    const matching = executions.find((e) => fits(e) && e.action === "UpgradeProgram");
    if (matching) used.add(executionKey(matching));
    correlation = matching ? "matched" : "unverified";
    if (!matching) alert("E12", `slot ${priorSlot} → ${slot}, chưa xác minh thực thi tương ứng`);
  }
  save();
  return correlation;
}

/**
 * Program mà guardian dựa vào nhưng nhóm không kiểm soát (Vector, verifier Falcon). Ai nâng cấp được verifier
 * thì giả được guardian (specs/authority-guard/security-review.md G9), nên mọi lần nâng cấp hay đổi upgrade
 * authority đều được báo (E14). Không có authority "đúng" để so: lần đọc đầu là baseline.
 */
export interface Dependency {
  name: string;
  program: Address;
  programData: Address;
  contacts: Contact[];
}

const DEPENDENCY_KEY = "dependency";

interface DependencyState {
  authority: Address | null;
  slot: string;
  revision: number;
}

function dependencyMessage(dependency: Dependency, changes: string[]) {
  return [
    `[Khẩn cấp] E14 Program phụ thuộc thay đổi · ${dependency.name}`,
    `Program ${dependency.program}`,
    ...changes.map((change) => `Thay đổi: ${change}`),
    "Guardian có thể bị giả nếu bản mới của verifier nhận chữ ký sai. Kiểm tra bản nâng cấp trước khi tin vào guardian.",
    `Explorer: https://explorer.solana.com/address/${dependency.program}?cluster=devnet`,
  ].join("\n");
}

function evaluateDependency(store: Storage, dependency: Dependency, account: Account) {
  const subject = `dependency:${dependency.program}`;
  const raw = store.snapshot(DEPENDENCY_KEY, subject);
  const previous: DependencyState | undefined = typeof raw === "string" ? JSON.parse(raw) : undefined;
  const { slot, authority } = decodeProgramData(account);
  if (previous && slot < BigInt(previous.slot)) return "stale";

  const changes: string[] = [];
  if (previous && slot > BigInt(previous.slot)) changes.push(`nâng cấp, slot ${previous.slot} → ${slot}`);
  if (previous && authority !== previous.authority) {
    changes.push(`upgrade authority ${previous.authority ?? "None"} → ${authority ?? "None"}`);
  }
  const revision = (previous?.revision ?? 0) + 1;
  const events: Intent[] = changes.length
    ? dependency.contacts.map((contact) => ({
      ...contact, subject: `transition:${subject}:${revision}` as const, event: "E14", reminder: "initial",
      message: dependencyMessage(dependency, changes),
    }))
    : [];
  const state: DependencyState = { authority, slot: slot.toString(), revision };
  store.save(DEPENDENCY_KEY, subject, JSON.stringify(state), events);
  if (!previous) return "baseline";
  return changes.length ? "changed" : "unchanged";
}

export interface RpcHealth {
  resource: string;
  operator: Contact;
}

// Resource is a stable local identifier, never a URL. Sharing it shares recovery and deduplication.
export async function observed<T>(store: Storage, clock: Pick<Clock, "now">,
  health: RpcHealth | undefined, watch: Pick<Watch, "guard" | "config">, read: () => Promise<T>) {
  if (!health) return read();
  const { resource, operator } = health;
  if (!/^[a-zA-Z0-9._-]{1,80}$/.test(resource)) throw new Error("Invalid RPC resource");
  const key = resource === "default" ? "rpc" : "rpc:" + resource;
  function reset() {
    const raw = store.snapshot(key, "outage");
    if (raw !== undefined && raw !== "null") store.save(key, "outage", "null", []);
  }
  let value: T;
  try {
    value = await read();
  } catch (error) {
    if (error instanceof RpcQuota || error instanceof UsageUnavailable) reset();
    if (error instanceof RpcUnavailable) {
      const now = clock.now();
      const raw = store.snapshot(key, "outage");
      const since: number = typeof raw === "string" ? JSON.parse(raw) ?? now : now;
      const alerts: Intent[] = [];
      if (now - since > 900_000) {
        alerts.push({ ...operator, subject: `transition:outage:${since}`, event: "E13", reminder: "initial",
          message: formatAlert(watch.guard, "E13", "Cảnh báo", "initial", watch.config, undefined, undefined,
            "RPC lỗi liên tục quá 15 phút") });
      }
      store.save(key, "outage", JSON.stringify(since), alerts);
    }
    throw error;
  }
  reset();
  return value;
}

export class AccountMonitor {
  constructor(
    private readonly rpc: Pick<MeteredRpc<Account | null>, "getMultipleAccounts">,
    private readonly store: Storage,
    private readonly clock: Pick<Clock, "now">,
    private readonly operator: Contact,
    private readonly resource = "default",
  ) {}

  private executions(guard: Address) {
    return executionsFromLog(executionsOf(this.store.snapshot(guard, "guard-fixture")));
  }

  async poll(watch: Watch, executions?: readonly Execution[]) {
    if (previousState(this.store, watch)?.released) return "released";
    let account: Account | null;
    try {
      const program = watch.role === "upgrade";
      const key = program ? watch.programData : watch.target;
      [account] = await observed(this.store, this.clock, { resource: this.resource, operator: this.operator },
        watch, () => this.rpc.getMultipleAccounts([key], program ? { offset: 0, length: 45 } : undefined));
    } catch (error) {
      if (!(error instanceof RpcUnavailable)) throw error;
      return "rpc_failure";
    }
    if (!account) return "account_missing";
    return evaluate(this.store, watch, account, executions ?? this.executions(watch.guard));
  }

  /**
   * Mọi program và mint đang theo dõi trong 2 lời gọi: 45 byte đầu của mọi ProgramData, rồi toàn bộ dữ liệu mint
   * (cần extension). Target đã rời Guard hợp lệ thì bỏ qua, không tốn credit.
   */
  async pollAll(watches: readonly Watch[]) {
    const active = watches.filter((w) => !previousState(this.store, w)?.released);
    const results = new Map<Watch, string>(watches.filter((w) => !active.includes(w)).map((w) => [w, "released"]));
    const programs = active.filter((w) => w.role === "upgrade");
    const mints = active.filter((w) => w.role !== "upgrade");
    for (const [group, slice] of [[programs, { offset: 0, length: 45 }], [mints, undefined]] as const) {
      if (!group.length) continue;
      let accounts: (Account | null)[];
      try {
        accounts = await observed(this.store, this.clock, { resource: this.resource, operator: this.operator }, group[0],
          () => this.rpc.getMultipleAccounts(group.map((w) => w.role === "upgrade" ? w.programData : w.target), slice));
      } catch (error) {
        if (!(error instanceof RpcUnavailable)) throw error;
        for (const w of group) results.set(w, "rpc_failure");
        continue;
      }
      group.forEach((w, i) => {
        const account = accounts[i];
        if (!account) return results.set(w, "account_missing");
        try {
          results.set(w, evaluate(this.store, w, account, this.executions(w.guard)));
        } catch (error) {
          if (error instanceof Error && "code" in error && String(error.code).startsWith("SQLITE_")) throw error;
          results.set(w, "invalid_account"); // dữ liệu không đúng loại: giữ trạng thái cũ, các target khác vẫn được kiểm
        }
      });
    }
    return watches.map((w) => results.get(w)!);
  }

  /** Mọi program phụ thuộc trong một lời gọi (45 byte đầu của mỗi ProgramData). */
  async pollDependencies(dependencies: readonly Dependency[]) {
    if (!dependencies.length) return [];
    let accounts: (Account | null)[];
    try {
      accounts = await observed(this.store, this.clock, { resource: "dependencies", operator: this.operator },
        { guard: dependencies[0].program },
        () => this.rpc.getMultipleAccounts(dependencies.map((d) => d.programData), { offset: 0, length: 45 }));
    } catch (error) {
      if (!(error instanceof RpcUnavailable)) throw error;
      return dependencies.map(() => "rpc_failure");
    }
    return dependencies.map((dependency, i) => {
      const account = accounts[i];
      return account ? evaluateDependency(this.store, dependency, account) : "account_missing";
    });
  }
}
