/**
 * Phục hồi Guard sau khi khoá operator bị lộ (C12, AC9): lockdown → đề xuất Unlock kèm operator mới → duyệt → thực thi.
 *
 * Luật nằm ở program (programs/authority-guard/src/actions.rs, AC15); ở đây kiểm lại để báo lỗi bằng lời trước khi ký.
 * Guardian ký bằng ví. Guardian Falcon ký ngoài Console: không có hàm nào ở đây nhận khoá riêng.
 */
import {
  AUTHORITY_GUARD_PROGRAM_ADDRESS,
  MODE_LOCKDOWN,
  approvalCount,
  findProposalPda,
  getApproveInstruction,
  getExecuteInstruction,
  getLockdownInstruction,
  getProposalDecoder,
  getProposalDiscriminatorBytes,
  getProposeInstruction,
  isGuardian,
  proposalState,
  type Guard,
  type Proposal,
} from "@quantum-exposure/authority-guard-client";
import { getBase64Encoder, isAddress, some, type Address, type Instruction, type TransactionSigner } from "@solana/kit";
import { DEMO_VECTOR_ADDRESS } from "./drill-key";
import { authorityPdaOf } from "./guard";
import type { CountedRpc } from "./rpc";

const DEFAULT_ADDRESS = "11111111111111111111111111111111";

/** Operator mới hợp lệ khi: là địa chỉ, khác operator hiện tại (coi như đã lộ), không phải guardian. */
export function validateNewOperator(guard: Guard, input: string): { ok: true; operator: Address } | { ok: false; reason: string } {
  const value = input.trim();
  if (!isAddress(value) || value === DEFAULT_ADDRESS) return { ok: false, reason: "Operator mới phải là một địa chỉ Solana hợp lệ." };
  if (value === guard.operator) {
    return { ok: false, reason: "Đây là operator hiện tại, khoá này coi như đã lộ. Hãy dùng một khoá mới." };
  }
  if (isGuardian(guard, value)) return { ok: false, reason: "Operator không được đồng thời là guardian." };
  if (value === DEMO_VECTOR_ADDRESS) return { ok: false, reason: "Khoá Falcon demo là khoá công khai, không được làm operator." };
  return { ok: true, operator: value };
}

export function buildLockdown(guard: Address, guardian: TransactionSigner): Instruction {
  return getLockdownInstruction({ guard, guardian });
}

/** `payer` trả rent của Proposal: với guardian ký bằng ví thì chính là guardian, với guardian Vector thì là fee payer. */
export async function buildUnlockProposal(
  guard: Address,
  proposalIndex: bigint,
  proposer: TransactionSigner,
  payer: TransactionSigner,
  newOperator: Address,
): Promise<Instruction> {
  return getProposeInstruction({
    guard,
    proposal: await findProposalPda(guard, proposalIndex),
    proposer,
    payer,
    action: { __kind: "Unlock", newOperator: some(newOperator) },
  });
}

export function buildApprove(guard: Address, proposal: Address, guardian: TransactionSigner): Instruction {
  return getApproveInstruction({ guard, proposal, guardian });
}

/** Unlock không cần account phụ; ai gửi cũng được. */
export async function buildUnlockExecute(guard: Address, proposal: Address): Promise<Instruction> {
  return getExecuteInstruction({ guard, proposal, authority: await authorityPdaOf(guard) });
}

export type UnlockProposal = {
  address: Address;
  index: bigint;
  newOperator: Address;
  proposer: Address;
  approvals: number;
  eta: bigint;
  state: ReturnType<typeof proposalState>;
  data: Proposal;
};

/**
 * Các đề xuất Unlock còn hiệu lực của lần lockdown này, mới nhất trước (1 credit). Chỉ đọc `scan` đề xuất gần nhất.
 * `now` là unix timestamp tính bằng giây.
 */
export async function loadUnlockProposals(
  rpc: CountedRpc,
  guardAddress: Address,
  guard: Guard,
  now: bigint,
  scan = 50,
): Promise<UnlockProposal[]> {
  const count = guard.proposalCount;
  if (guard.mode !== MODE_LOCKDOWN || count === 0n) return [];
  const first = count > BigInt(scan) ? count - BigInt(scan) : 0n;
  const indexes = Array.from({ length: Number(count - first) }, (_, i) => first + BigInt(i));
  const addresses = await Promise.all(indexes.map((i) => findProposalPda(guardAddress, i)));
  const { value } = await rpc.getMultipleAccounts(addresses, { encoding: "base64" }).send();
  const discriminator = getProposalDiscriminatorBytes();
  const found: UnlockProposal[] = [];
  value.forEach((account, i) => {
    if (!account || account.owner !== AUTHORITY_GUARD_PROGRAM_ADDRESS) return;
    const bytes = getBase64Encoder().encode(account.data[0]);
    if (!discriminator.every((byte, at) => bytes[at] === byte)) return;
    const data = getProposalDecoder().decode(bytes);
    if (data.action.__kind !== "Unlock" || data.action.newOperator.__option !== "Some") return;
    const state = proposalState(guard, data, now);
    if (state !== "waiting" && state !== "ready") return;
    found.push({
      address: addresses[i],
      index: indexes[i],
      newOperator: data.action.newOperator.value,
      proposer: data.proposer,
      approvals: approvalCount(data),
      eta: data.eta,
      state,
      data,
    });
  });
  return found.reverse();
}

/** Ví này đã duyệt đề xuất chưa. */
export function hasApproved(guard: Guard, proposal: Proposal, guardian: Address): boolean {
  const index = guard.guardians.slice(0, guard.guardianCount).indexOf(guardian);
  return index >= 0 && (proposal.approvals & (1 << index)) !== 0;
}

/** Đọc lại sau Unlock: Guard phải về Normal với đúng operator mới. */
export function isRecovered(guard: Guard, newOperator: Address): boolean {
  return guard.mode !== MODE_LOCKDOWN && guard.operator === newOperator;
}
