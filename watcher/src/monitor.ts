import { formatAlert, type AlertConfig } from "./alerts.js";
import { type Address } from "@solana/kit";
import { decodeMint, decodeProgramData, type Account } from "./decode.js";
import { RpcQuota, RpcUnavailable, UsageUnavailable, type Clock, type MeteredRpc } from "./rpc.js";
import type { Intent, WatcherStore } from "./store.js";

type Contact = Pick<Intent, "channel" | "destination">;
export type Watch = {
  guard: Address;
  target: Address;
  expected: Address;
  contacts: Contact[];
  config?: AlertConfig;
} & (
  | { role: "upgrade"; programData: Address }
  | { role: "mint" | "freeze" | "permanent_delegate" }
);

export interface Execution {
  event: "E5" | "E6";
  guard: Address;
  target: Address;
  action: string;
  slot?: bigint;
  verified: boolean;
}

interface State {
  expected: Address;
  authority: Address | null;
  slot?: string;
  revision: number;
}

type Storage = Pick<WatcherStore, "snapshot" | "save">;

function evaluate(store: Storage, watch: Watch, account: Account, executions?: readonly Execution[]) {
  const { guard, target, expected, role } = watch;
  const subject = `${role}:${target}`;
  const raw = store.snapshot(guard, subject);
  const previous: State | undefined = typeof raw === "string" ? JSON.parse(raw) : undefined;
  const observed = role === "upgrade" ? decodeProgramData(account) : { authority: decodeMint(account)[role] };
  const slot = "slot" in observed ? observed.slot : undefined;
  const priorSlot = previous?.slot === undefined ? undefined : BigInt(previous.slot);
  if (slot !== undefined && priorSlot !== undefined && slot < priorSlot) return "stale";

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
  if (observed.authority !== expected && (observed.authority !== previous?.authority || previous?.expected !== expected)) {
    alert("E11", `PDA dự kiến ${expected}, authority quan sát ${observed.authority ?? "None"}`);
  }

  let correlation = "unchanged";
  if (priorSlot === undefined) correlation = "baseline";
  else if (slot !== undefined && slot > priorSlot) {
    const matching = executions?.some((execution) =>
      (execution.event === "E5" || execution.event === "E6") && execution.verified &&
      execution.guard === guard && execution.target === target &&
      execution.action === "UpgradeProgram" && execution.slot === slot);
    correlation = matching ? "matched" : "unverified";
    if (!matching) alert("E12", `slot ${priorSlot} → ${slot}, chưa xác minh thực thi tương ứng`);
  }
  const state: State = { expected, authority: observed.authority, slot: slot?.toString(), revision };
  store.save(guard, subject, JSON.stringify(state), events);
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

  async poll(watch: Watch, executions?: readonly Execution[]) {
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
    return evaluate(this.store, watch, account, executions);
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
