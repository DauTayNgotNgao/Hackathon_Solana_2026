/**
 * Quyền đang nằm trong vault Squads v4 (C8, plan mục 4b): Console không ký trực tiếp mà tạo một đề xuất Squads.
 * Các member còn lại duyệt và thực thi trong app Squads.
 */
import * as multisig from "@sqds/multisig-kit";
import { getBase64Encoder, type Address, type Instruction, type TransactionSendingSigner } from "@solana/kit";
import type { CountedRpc } from "./rpc";

export const SQUADS_PROGRAM = multisig.PROGRAM_ADDRESS as Address;
export const MAX_VAULT_INDEX = 3;

export type MultisigInfo = {
  address: Address;
  threshold: number;
  transactionIndex: bigint;
  members: Array<{ key: Address; mask: number }>;
};

/** Đọc account multisig (1 credit); kiểm owner là program Squads v4. */
export async function loadMultisig(rpc: CountedRpc, address: Address): Promise<MultisigInfo | null> {
  const { value } = await rpc.getMultipleAccounts([address], { encoding: "base64" }).send();
  const account = value[0];
  if (!account || account.owner !== SQUADS_PROGRAM) return null;
  const data = getBase64Encoder().encode(account.data[0]);
  const discriminator = multisig.accounts.MULTISIG_DISCRIMINATOR;
  if (!discriminator.every((byte, i) => data[i] === byte)) return null;
  const ms = multisig.accounts.getMultisigDecoder().decode(data);
  return {
    address,
    threshold: ms.threshold,
    transactionIndex: ms.transactionIndex,
    members: ms.members.map((m) => ({ key: m.key, mask: m.permissions.mask })),
  };
}

/** Vault index (0..MAX_VAULT_INDEX) mà vault PDA đúng bằng `authority`, hoặc null. */
export async function findVaultIndex(multisigAddress: Address, authority: Address): Promise<number | null> {
  for (let index = 0; index <= MAX_VAULT_INDEX; index++) {
    const [vault] = await multisig.getVaultPda({ multisigPda: multisigAddress, index });
    if (vault === authority) return index;
  }
  return null;
}

export function memberPermissions(ms: MultisigInfo, wallet: Address): { initiate: boolean; vote: boolean } | null {
  const member = ms.members.find((m) => m.key === wallet);
  if (!member) return null;
  return {
    initiate: (member.mask & multisig.Permission.Initiate) !== 0,
    vote: (member.mask & multisig.Permission.Vote) !== 0,
  };
}

export type SquadsCheck =
  | { ok: true; vault: Address; vaultIndex: number; canVote: boolean; multisig: MultisigInfo }
  | { ok: false; reason: string };

/** Vault của multisig có đúng đang giữ quyền, và ví có được tạo đề xuất không. */
export async function checkSquads(
  rpc: CountedRpc,
  multisigAddress: Address,
  authority: Address | null,
  wallet: Address | null,
): Promise<SquadsCheck> {
  if (!wallet) return { ok: false, reason: "No wallet is connected." };
  if (!authority) return { ok: false, reason: "There is no authority to move." };
  const ms = await loadMultisig(rpc, multisigAddress);
  if (!ms) return { ok: false, reason: "This address is not a Squads v4 multisig." };
  const vaultIndex = await findVaultIndex(multisigAddress, authority);
  if (vaultIndex === null) {
    return { ok: false, reason: `The current authority (${authority}) is not vault 0–${MAX_VAULT_INDEX} of this multisig.` };
  }
  const permissions = memberPermissions(ms, wallet);
  if (!permissions) return { ok: false, reason: "The connected wallet is not a member of the multisig." };
  if (!permissions.initiate) return { ok: false, reason: "The connected wallet can’t create proposals (Initiate)." };
  return { ok: true, vault: authority, vaultIndex, canVote: permissions.vote, multisig: ms };
}

/**
 * Các lệnh tạo đề xuất Squads chạy `inner` (adopt_program/adopt_mint với vault là current_authority).
 * Member trả rent cho account giao dịch và đề xuất; tự duyệt luôn nếu có quyền Vote.
 */
export async function buildSquadsProposal(params: {
  multisig: MultisigInfo;
  vault: Address;
  vaultIndex: number;
  member: TransactionSendingSigner;
  canVote: boolean;
  inner: Instruction[];
  memo?: string;
}): Promise<{ transactionIndex: bigint; instructions: Instruction[] }> {
  const transactionIndex = params.multisig.transactionIndex + 1n;
  const multisigPda = params.multisig.address;
  const instructions = [
    await multisig.instructions.vaultTransactionCreate({
      multisigPda,
      transactionIndex,
      creator: params.member,
      vaultIndex: params.vaultIndex,
      ephemeralSigners: 0,
      transactionMessage: { payerKey: params.vault, instructions: params.inner },
      memo: params.memo,
    }),
    await multisig.instructions.proposalCreate({ multisigPda, transactionIndex, creator: params.member }),
  ];
  if (params.canVote) {
    instructions.push(await multisig.instructions.proposalApprove({ multisigPda, transactionIndex, member: params.member }));
  }
  return { transactionIndex, instructions };
}

export function squadsAppUrl(multisigAddress: Address): string {
  return `https://app.squads.so/squads/${multisigAddress}/transactions`;
}
