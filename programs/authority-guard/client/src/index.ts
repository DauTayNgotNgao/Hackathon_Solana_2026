/**
 * Client TypeScript của Authority Guard (@solana/kit).
 *
 * `./generated` do Codama sinh từ `programs/authority-guard/idl/authority_guard.json` (đừng sửa tay; chạy
 * `npm run generate`). File này thêm những gì IDL không tả được: PDA của Proposal, account phụ mà `execute`
 * và `propose` cần cho từng hành động, offset byte cho Watcher (docs/data-contract.md mục 3).
 *
 * Không có hàm nào nhận hay lưu khoá riêng: người gọi tự đưa signer (ví trình duyệt, Vector...).
 */
import {
  AccountRole,
  getAddressEncoder,
  getProgramDerivedAddress,
  getU64Encoder,
  type AccountMeta,
  type Address,
  type Instruction,
} from "@solana/kit";
import { AUTHORITY_GUARD_PROGRAM_ADDRESS, type Action, type ActionArgs, type Guard, type Proposal } from "./generated";

export * from "./generated";

export const LOADER_V3 = "BPFLoaderUpgradeab1e11111111111111111111111" as Address;
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" as Address;
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" as Address;
export const SYSVAR_RENT = "SysvarRent111111111111111111111111111111111" as Address;
export const SYSVAR_CLOCK = "SysvarC1ock11111111111111111111111111111111" as Address;

export const MODE_NORMAL = 0;
export const MODE_LOCKDOWN = 1;
export const STATUS_PENDING = 0;
export const STATUS_EXECUTED = 1;
export const STATUS_CANCELLED = 2;

/** Offset byte, tính cả 8 byte discriminator. Khớp docs/data-contract.md mục 3; test kiểm lại. */
export const GUARD_OFFSETS = {
  creator: 8,
  guardId: 40,
  operator: 48,
  guardians: 80,
  guardianCount: 240,
  guardianThreshold: 241,
  operatorDelay: 242,
  guardianDelay: 250,
  mode: 258,
  modeEpoch: 259,
  proposalCount: 263,
  authorityBump: 271,
  bump: 272,
  fastTrackThreshold: 273,
} as const;
export const GUARD_SIZE = 274;

export const PROPOSAL_OFFSETS = {
  guard: 8,
  index: 40,
  proposer: 48,
  byGuardian: 80,
  modeEpoch: 81,
  createdAt: 85,
  eta: 93,
  approvals: 101,
  status: 102,
  fastTrack: 103,
  executedAt: 104,
  bump: 112,
  action: 113,
} as const;
/** Proposal luôn được cấp đủ chỗ cho Action lớn nhất. */
export const PROPOSAL_SIZE = 334;

export async function findProposalPda(guard: Address, index: bigint | number): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: AUTHORITY_GUARD_PROGRAM_ADDRESS,
    seeds: ["proposal", getAddressEncoder().encode(guard), getU64Encoder().encode(BigInt(index))],
  });
  return pda;
}

export async function findProgramDataAddress(program: Address): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: LOADER_V3,
    seeds: [getAddressEncoder().encode(program)],
  });
  return pda;
}

const readonly = (address: Address): AccountMeta => ({ address, role: AccountRole.READONLY });
const writable = (address: Address): AccountMeta => ({ address, role: AccountRole.WRITABLE });

function addressOf(value: Address | { address: Address }): Address {
  return typeof value === "string" ? value : value.address;
}

/** Account phụ `propose` cần: buffer của `UpgradeProgram` (Guard kiểm buffer đã do Authority PDA giữ). */
export function proposeRemainingAccounts(action: ActionArgs): AccountMeta[] {
  return action.__kind === "UpgradeProgram" ? [readonly(addressOf(action.buffer))] : [];
}

export type ExecuteExtras = {
  /** Program sở hữu mint (SPL Token hoặc Token-2022), bắt buộc với `SetTokenAuthority`. */
  tokenProgram?: Address;
  /** `SetProgramAuthority`: người nhận cùng ký thì loader dùng `SetAuthorityChecked`. */
  newAuthorityIsSigner?: boolean;
};

/** Account phụ `execute` cần cho từng hành động, đúng thứ tự trong README của program. */
export async function executeRemainingAccounts(action: ActionArgs, extras: ExecuteExtras = {}): Promise<AccountMeta[]> {
  switch (action.__kind) {
    case "UpgradeProgram": {
      const program = addressOf(action.program);
      return [
        writable(program),
        writable(await findProgramDataAddress(program)),
        writable(addressOf(action.buffer)),
        writable(addressOf(action.spill)),
        readonly(SYSVAR_RENT),
        readonly(SYSVAR_CLOCK),
        readonly(LOADER_V3),
      ];
    }
    case "SetProgramAuthority": {
      const program = addressOf(action.program);
      const receiver = addressOf(action.newAuthority);
      return [
        readonly(program),
        writable(await findProgramDataAddress(program)),
        { address: receiver, role: extras.newAuthorityIsSigner ? AccountRole.READONLY_SIGNER : AccountRole.READONLY },
        readonly(LOADER_V3),
      ];
    }
    case "SetTokenAuthority": {
      if (!extras.tokenProgram) throw new Error("SetTokenAuthority cần extras.tokenProgram (owner của mint)");
      return [writable(addressOf(action.mint)), readonly(extras.tokenProgram)];
    }
    default:
      return [];
  }
}

/** Gắn thêm account phụ vào cuối một lệnh đã sinh. */
export function withRemainingAccounts<T extends Instruction>(instruction: T, extra: AccountMeta[]): T {
  return { ...instruction, accounts: [...(instruction.accounts ?? []), ...extra] };
}

export function guardianIndex(guard: Guard, who: Address): number {
  return guard.guardians.slice(0, guard.guardianCount).indexOf(who);
}

export function isGuardian(guard: Guard, who: Address): boolean {
  return guardianIndex(guard, who) >= 0;
}

/** Đề xuất tạo ở epoch cũ (trước lockdown, unlock hay đổi operator/guardian) không bao giờ thực thi được nữa. */
export function isStale(guard: Guard, proposal: Proposal): boolean {
  return proposal.modeEpoch !== guard.modeEpoch;
}

export function approvalCount(proposal: Proposal): number {
  let n = 0;
  for (let bits = proposal.approvals; bits; bits >>= 1) n += bits & 1;
  return n;
}

/**
 * Số phiếu để đề xuất của operator chạy ngay, không chờ `eta`; `null` nếu Guard không có đường nhanh.
 * Chỉ `UpgradeProgram` dùng `fastTrackThreshold`; hành động khác luôn cần mọi guardian (spec 5.5).
 */
export function fastTrackVotes(guard: Guard, action: Pick<Action, "__kind">): number | null {
  if (guard.guardianCount < 2) return null;
  return action.__kind === "UpgradeProgram" && guard.fastTrackThreshold !== 0
    ? guard.fastTrackThreshold
    : guard.guardianCount;
}

/**
 * Trạng thái để hiển thị. `now` là unix timestamp (giây) của cluster.
 * Đường nhanh (đủ `fastTrackVotes` phiếu) được thực thi trước `eta`.
 */
export function proposalState(
  guard: Guard,
  proposal: Proposal,
  now: bigint,
): "executed" | "cancelled" | "stale" | "ready" | "fast_track_ready" | "waiting" {
  if (proposal.status === STATUS_EXECUTED) return "executed";
  if (proposal.status === STATUS_CANCELLED) return "cancelled";
  if (isStale(guard, proposal)) return "stale";
  if (proposal.byGuardian) {
    if (approvalCount(proposal) < guard.guardianThreshold) return "waiting";
    return now >= proposal.eta ? "ready" : "waiting";
  }
  if (now >= proposal.eta) return "ready";
  const need = fastTrackVotes(guard, proposal.action);
  return need !== null && approvalCount(proposal) >= need && guard.mode === MODE_NORMAL ? "fast_track_ready" : "waiting";
}
