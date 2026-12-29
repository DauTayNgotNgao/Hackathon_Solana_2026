import { type Address } from "@solana/kit";

// Semantic dev fixtures only. These are not wire tags or Borsh payloads.
export interface Guard {
  address: Address;
  creator: Address;
  guard_id: bigint;
  operator: Address;
  guardians: readonly Address[];
  guardian_count: number;
  guardian_threshold: number;
  operator_delay: bigint;
  guardian_delay: bigint;
  mode: 0 | 1;
  mode_epoch: number;
  proposal_count: bigint;
  authority_bump: number;
  bump: number;
  /** Số phiếu để UpgradeProgram chạy ngay; 0 = mọi guardian. */
  fast_track_threshold: number;
}

export interface Proposal {
  guard: Address;
  index: bigint;
  proposer: Address;
  by_guardian: boolean;
  mode_epoch: number;
  action: { name: string; params: Record<string, unknown> };
  created_at: bigint;
  eta: bigint;
  approvals: number;
  status: 0 | 1 | 2;
  fast_track: boolean;
  executed_at: bigint;
}

function integer(value: number, max: number) {
  if (!Number.isInteger(value) || value < 0 || value > max) throw new Error("Invalid fixture integer");
}

function wide(value: bigint, signed = false) {
  const exact = signed ? BigInt.asIntN(64, value) : BigInt.asUintN(64, value);
  if (typeof value !== "bigint" || exact !== value) throw new Error("Invalid 64-bit fixture value");
}

export function indexSeed(index: bigint) {
  wide(index);
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(index);
  return bytes;
}

export function validateGuard(guard: Guard) {
  wide(guard.guard_id);
  wide(guard.proposal_count);
  wide(guard.operator_delay, true);
  wide(guard.guardian_delay, true);
  integer(guard.mode_epoch, 0xffffffff);
  integer(guard.mode, 1);
  integer(guard.authority_bump, 255);
  integer(guard.bump, 255);
  integer(guard.guardian_count, 5);
  integer(guard.guardian_threshold, guard.guardian_count);
  if (guard.guardian_threshold === 0 || guard.guardians.length !== guard.guardian_count ||
      new Set(guard.guardians).size !== guard.guardian_count) throw new Error("Invalid active guardians");
  const fast = guard.fast_track_threshold;
  integer(fast, guard.guardian_count);
  if (fast !== 0 && fast < Math.max(2, guard.guardian_threshold)) throw new Error("Invalid fast track threshold");
}

/** Số phiếu để đề xuất chạy ngay, cùng luật với `Guard::fast_track_votes` trong program; null nếu không có đường nhanh. */
export function fastTrackVotes(guard: Guard, action: string) {
  if (guard.guardian_count < 2) return null;
  return action === "UpgradeProgram" && guard.fast_track_threshold !== 0
    ? guard.fast_track_threshold : guard.guardian_count;
}

/** Số phiếu còn thiếu để cài code mới ngay. null nếu đề xuất này không đi được đường nhanh hoặc đã tới eta. */
export function upgradeVotesMissing(guard: Guard, proposal: Proposal, now: bigint) {
  const needed = fastTrackVotes(guard, proposal.action.name);
  if (needed === null || proposal.action.name !== "UpgradeProgram" || proposal.status !== 0 || proposal.by_guardian ||
      guard.mode !== 0 || proposal.mode_epoch !== guard.mode_epoch || proposal.eta <= now) return null;
  let votes = 0;
  for (let bits = proposal.approvals; bits; bits >>= 1) votes += bits & 1;
  return Math.max(0, needed - votes);
}

export function validateProposal(proposal: Proposal, guard: Guard, index: bigint) {
  wide(proposal.index);
  wide(proposal.created_at, true);
  wide(proposal.eta, true);
  wide(proposal.executed_at, true);
  integer(proposal.mode_epoch, 0xffffffff);
  integer(proposal.approvals, 31);
  integer(proposal.status, 2);
  if (proposal.guard !== guard.address || proposal.index !== index ||
      proposal.mode_epoch > guard.mode_epoch ||
      (proposal.mode_epoch === guard.mode_epoch && proposal.approvals >= 2 ** guard.guardian_count) ||
      typeof proposal.by_guardian !== "boolean" || typeof proposal.fast_track !== "boolean") {
    throw new Error("Invalid proposal fixture");
  }
}

export interface FixtureSource {
  // "idl": decoded from chain bytes by guard-account.ts (layout checked against real program accounts).
  kind: "fixture" | "idl";
  firstIndex: bigint;
  // A trusted fixture can identify proposals already pending at the initial observation.
  initialPending?: readonly Proposal[];
  read(indices: readonly bigint[]): Promise<ReadonlyMap<bigint, Proposal | null>>;
}
