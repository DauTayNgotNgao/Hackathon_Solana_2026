/**
 * Tạo lệnh Authority Guard cho Console (C5, C6), dùng client sinh từ IDL (`programs/authority-guard/client`).
 * Kiểm tham số ở đây trước khi gửi, cùng giới hạn với program (programs/authority-guard/src/state.rs),
 * để người dùng thấy lỗi bằng lời trước khi ký.
 */
import {
  findAuthorityPda,
  findGuardPda,
  findProgramDataAddress,
  getAdoptMintInstruction,
  getAdoptProgramInstruction,
  getInitGuardInstructionAsync,
  LOADER_V3,
  TokenAuthority,
} from "@quantum-exposure/authority-guard-client";
import { isAddress, type Address, type Instruction, type TransactionSigner } from "@solana/kit";
import type { CountedRpc } from "./rpc";
import { DEMO_VECTOR_ADDRESS } from "./drill-key";

export { TokenAuthority };

export const DAY = 86_400;
export const MAX_GUARDIANS = 5;
/** Program build thường: tối thiểu 1 ngày. Build `devnet` cho phép 60 giây để demo. */
export const MIN_OPERATOR_DELAY = Number(process.env.NEXT_PUBLIC_MIN_OPERATOR_DELAY || DAY);
export const MAX_OPERATOR_DELAY = 30 * DAY;
export const MAX_GUARDIAN_DELAY = 7 * DAY;
const DEFAULT_ADDRESS = "11111111111111111111111111111111";

export type GuardForm = {
  operator: string;
  guardians: string[];
  threshold: number;
  operatorDelay: number;
  guardianDelay: number;
  /** Số phiếu để nâng cấp program ngay; 0 hoặc bỏ trống = mọi guardian. */
  fastTrackThreshold?: number;
};

export type GuardParams = {
  operator: Address;
  guardians: Address[];
  threshold: number;
  operatorDelay: bigint;
  guardianDelay: bigint;
  fastTrackThreshold: number;
};

/** Kiểm tham số; trả về danh sách lỗi bằng tiếng Việt, hoặc tham số đã chuẩn hoá. */
export function validateGuardForm(form: GuardForm): { ok: true; params: GuardParams } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const operator = form.operator.trim();
  const guardians = form.guardians.map((g) => g.trim()).filter(Boolean);

  if (!isAddress(operator) || operator === DEFAULT_ADDRESS) errors.push("The operator must be a valid Solana address.");
  if (guardians.length === 0) errors.push("Add at least 1 guardian.");
  if (guardians.length > MAX_GUARDIANS) errors.push(`Use at most ${MAX_GUARDIANS} guardians.`);
  for (const g of guardians) {
    if (!isAddress(g) || g === DEFAULT_ADDRESS) errors.push(`Guardian "${g}" is not a valid address.`);
  }
  if (new Set(guardians).size !== guardians.length) errors.push("The same guardian is listed twice.");
  if (guardians.includes(DEMO_VECTOR_ADDRESS)) {
    errors.push("The demo Falcon key is public and only for the drill page; it can’t be a guardian of a real Guard.");
  }
  if (guardians.includes(operator)) errors.push("The operator can’t also be a guardian.");
  if (!Number.isInteger(form.threshold) || form.threshold < 1 || form.threshold > guardians.length) {
    errors.push(`The threshold must be between 1 and ${Math.max(guardians.length, 1)}.`);
  }
  if (!Number.isInteger(form.operatorDelay) || form.operatorDelay < MIN_OPERATOR_DELAY || form.operatorDelay > MAX_OPERATOR_DELAY) {
    errors.push(`The operator time lock must be between ${MIN_OPERATOR_DELAY} seconds and 30 days.`);
  }
  if (!Number.isInteger(form.guardianDelay) || form.guardianDelay < 0 || form.guardianDelay > MAX_GUARDIAN_DELAY) {
    errors.push("The guardian time lock must be between 0 and 7 days.");
  }
  const fastTrack = form.fastTrackThreshold ?? 0;
  if (fastTrack !== 0 && !(Number.isInteger(fastTrack) && fastTrack >= Math.max(2, form.threshold) && fastTrack <= guardians.length)) {
    errors.push("Emergency votes must be every guardian, or at least 2 and no lower than the threshold.");
  }
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    params: {
      operator: operator as Address,
      guardians: guardians as Address[],
      threshold: form.threshold,
      operatorDelay: BigInt(form.operatorDelay),
      guardianDelay: BigInt(form.guardianDelay),
      fastTrackThreshold: fastTrack,
    },
  };
}

/**
 * Cấu hình program cho phép nhưng yếu (security-review.md G4). Không chặn, người dùng phải xác nhận đã hiểu.
 */
export function guardWarnings(params: GuardParams): string[] {
  const warnings: string[] = [];
  if (params.guardians.length < 2) {
    warnings.push("Only 1 guardian: if that key is lost, no one can lift a lockdown; if it leaks, the attacker can lock the Guard and move the authority alone.");
  } else if (params.threshold < 2) {
    warnings.push("Threshold 1: during a lockdown, one leaked guardian key is enough to move the authority away.");
  }
  if (params.guardianDelay < BigInt(DAY)) {
    warnings.push("Guardian time lock under 24 hours: the other guardians have little time to spot and cancel a proposal from a leaked guardian key.");
  }
  const { fastTrackThreshold: k, guardians } = params;
  if (k !== 0 && k < guardians.length) {
    warnings.push(`Emergency upgrades need only ${k} of ${guardians.length} guardians: anyone with the operator key and ${k} guardian keys can install bad code right away, with no time lock.`);
  }
  return warnings;
}

/** Các ngưỡng thấp hơn "mọi guardian" mà program cho phép. */
export function fastTrackChoices(guardianCount: number, threshold: number): number[] {
  const from = Math.max(2, threshold);
  return Array.from({ length: Math.max(0, guardianCount - from) }, (_, i) => from + i);
}

/** guard_id nhỏ nhất chưa dùng của `creator` (1 lời gọi getMultipleAccounts cho 10 id đầu). */
export async function nextGuardId(rpc: CountedRpc, creator: Address, scan = 10): Promise<bigint> {
  const ids = Array.from({ length: scan }, (_, i) => BigInt(i));
  const pdas = await Promise.all(ids.map(async (guardId) => (await findGuardPda({ creator, guardId }))[0]));
  const { value } = await rpc.getMultipleAccounts(pdas, { encoding: "base64", dataSlice: { offset: 0, length: 0 } }).send();
  const free = value.findIndex((account) => account === null);
  if (free < 0) throw new Error(`This wallet already has ${scan} Guards; use another wallet.`);
  return ids[free];
}

export async function buildInitGuard(
  creator: TransactionSigner,
  guardId: bigint,
  params: GuardParams,
): Promise<{ guard: Address; authority: Address; instruction: Instruction }> {
  const [guard] = await findGuardPda({ creator: creator.address, guardId });
  const [authority] = await findAuthorityPda({ guard });
  const instruction = await getInitGuardInstructionAsync({
    creator,
    guardId,
    operator: params.operator,
    guardians: params.guardians,
    guardianThreshold: params.threshold,
    operatorDelay: params.operatorDelay,
    guardianDelay: params.guardianDelay,
    fastTrackThreshold: params.fastTrackThreshold,
  });
  return { guard, authority, instruction };
}

export async function buildAdoptProgram(guard: Address, program: Address, currentAuthority: TransactionSigner) {
  const [authority] = await findAuthorityPda({ guard });
  return getAdoptProgramInstruction({
    guard,
    program,
    programdata: await findProgramDataAddress(program),
    currentAuthority,
    authority,
    loader: LOADER_V3,
  });
}

export async function buildAdoptMint(
  guard: Address,
  mint: Address,
  tokenProgram: Address,
  currentAuthority: TransactionSigner,
  authorityType: TokenAuthority,
) {
  const [authority] = await findAuthorityPda({ guard });
  return getAdoptMintInstruction({ guard, mint, currentAuthority, authority, tokenProgram, authorityType });
}

export async function authorityPdaOf(guard: Address): Promise<Address> {
  return (await findAuthorityPda({ guard }))[0];
}
