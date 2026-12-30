/**
 * Luồng chuyển quyền vào Guard (C4, C6, C7): kiểm ví có đúng là authority hiện tại (AC3), xác nhận 4 ký tự (AC4),
 * bảng trước/sau, và đọc lại chain sau khi gửi (AC5).
 */
import {
  AUTHORITY_GUARD_PROGRAM_ADDRESS,
  getGuardDecoder,
  getGuardDiscriminatorBytes,
  getGuardSize,
  type Guard,
} from "@quantum-exposure/authority-guard-client";
import { getBase64Encoder, type Address } from "@solana/kit";
import { readLiveAuthority, type LiveAuthority } from "./authorities";
import type { CountedRpc } from "./rpc";
import { TokenAuthority } from "./guard";

/** Quyền có thể đưa vào Guard. */
export type ProtectTarget =
  | { kind: "program"; address: Address }
  | { kind: "mint"; address: Address; tokenProgram: Address; authorityType: TokenAuthority };

export type Eligibility =
  | { ok: true; target: ProtectTarget; current: Address }
  | { ok: false; reason: string };

const AUTHORITY_LABEL: Record<TokenAuthority, string> = {
  [TokenAuthority.MintTokens]: "mint authority",
  [TokenAuthority.FreezeAccount]: "freeze authority",
  [TokenAuthority.PermanentDelegate]: "permanent delegate",
  [TokenAuthority.CloseMint]: "close authority (đóng mint)",
  [TokenAuthority.TransferFeeConfig]: "transfer fee config authority",
  [TokenAuthority.WithheldWithdraw]: "withdraw withheld authority",
  [TokenAuthority.InterestRate]: "interest rate authority",
  [TokenAuthority.TransferHookProgramId]: "transfer hook authority",
  [TokenAuthority.MetadataPointer]: "metadata pointer authority",
  [TokenAuthority.GroupPointer]: "group pointer authority",
  [TokenAuthority.GroupMemberPointer]: "group member pointer authority",
  [TokenAuthority.ScaledUiAmount]: "scaled UI amount authority",
  [TokenAuthority.Pause]: "pause authority",
  [TokenAuthority.ConfidentialTransferMint]: "confidential transfer authority",
  [TokenAuthority.ConfidentialTransferFeeConfig]: "confidential transfer fee authority",
};

/** Mọi kiểu quyền của mint mà Guard giữ được, theo thứ tự hiện trong Console. */
export const TOKEN_AUTHORITIES = Object.values(TokenAuthority).filter((v): v is TokenAuthority => typeof v === "number");

export function authorityLabel(kind: TokenAuthority): string {
  return AUTHORITY_LABEL[kind];
}

function mintHolder(live: Extract<LiveAuthority, { kind: "mint" }>, kind: TokenAuthority): Address | null {
  switch (kind) {
    case TokenAuthority.MintTokens:
      return live.mintAuthority;
    case TokenAuthority.FreezeAccount:
      return live.freezeAuthority;
    case TokenAuthority.PermanentDelegate:
      return live.permanentDelegate;
    default:
      return live.otherAuthorities.find((other) => other.authority === kind)?.holder ?? null;
  }
}

/** Ai đang giữ quyền (program: upgrade authority; mint: loại quyền đã chọn). */
export function currentHolder(live: LiveAuthority, authorityType: TokenAuthority = TokenAuthority.MintTokens): Address | null {
  if (live.kind === "program_upgradeable") return live.upgradeAuthority;
  if (live.kind === "mint") return mintHolder(live, authorityType);
  return null;
}

/**
 * AC3: chỉ ví đang giữ quyền mới được sang bước chuyển quyền. `wallet` null nghĩa là chưa kết nối ví.
 * `authorityType` chỉ dùng cho mint.
 */
export function checkEligibility(
  live: LiveAuthority,
  wallet: Address | null,
  authorityType: TokenAuthority = TokenAuthority.MintTokens,
): Eligibility {
  if (!wallet) return { ok: false, reason: "Chưa kết nối ví." };
  switch (live.kind) {
    case "program_upgradeable": {
      if (!live.upgradeAuthority) return { ok: false, reason: "Program đã khoá vĩnh viễn: không còn quyền để bảo vệ." };
      if (live.upgradeAuthority !== wallet) {
        return { ok: false, reason: `Ví đang kết nối không phải upgrade authority (${live.upgradeAuthority}).` };
      }
      return { ok: true, target: { kind: "program", address: live.address }, current: wallet };
    }
    case "mint": {
      const holder = mintHolder(live, authorityType);
      const label = authorityLabel(authorityType);
      if (!holder) return { ok: false, reason: `Mint không có ${label}: không có gì để bảo vệ.` };
      if (holder !== wallet) return { ok: false, reason: `Ví đang kết nối không phải ${label} (${holder}).` };
      return {
        ok: true,
        target: { kind: "mint", address: live.address, tokenProgram: live.tokenProgram, authorityType },
        current: wallet,
      };
    }
    case "program_immutable":
      return { ok: false, reason: "Program dùng loader cũ, không nâng cấp được: không có quyền để chuyển." };
    case "not_found":
      return { ok: false, reason: "Không có account ở địa chỉ này." };
    default:
      return { ok: false, reason: "Địa chỉ này không phải program nâng cấp được hay mint." };
  }
}

/**
 * Những quyền khác của mint vẫn nằm ngoài Guard sau lần adopt này (security-review.md G7).
 * Mỗi quyền phải chuyển riêng. Metadata, group và permissioned burn của Token-2022 thì Guard chưa giữ được.
 */
export function mintGaps(live: LiveAuthority, authorityType: TokenAuthority, authorityPda: Address): string[] {
  if (live.kind !== "mint") return [];
  const gaps: string[] = [];
  for (const kind of [TokenAuthority.MintTokens, TokenAuthority.FreezeAccount, TokenAuthority.PermanentDelegate]) {
    if (kind === authorityType) continue;
    const holder = mintHolder(live, kind);
    if (holder && holder !== authorityPda) {
      gaps.push(`${authorityLabel(kind)} vẫn do ${holder} giữ. Bảo vệ quyền này bằng một lần chuyển nữa.`);
    }
  }
  for (const other of live.otherAuthorities) {
    if (other.holder === authorityPda || other.authority === authorityType) continue;
    gaps.push(other.authority === undefined
      ? `Guard chưa giữ được quyền ${other.label} (${other.extension}); quyền này vẫn do ${other.holder} giữ.`
      : `${authorityLabel(other.authority)} (${other.label}) vẫn do ${other.holder} giữ. Bảo vệ quyền này bằng một lần chuyển nữa.`);
  }
  return gaps;
}

/** 4 ký tự cuối của địa chỉ, người dùng phải gõ lại đúng (phân biệt hoa thường). */
export function confirmationCode(address: string): string {
  return address.slice(-4);
}

/** AC4: sai thì không được tạo giao dịch. */
export function isConfirmed(input: string, address: string): boolean {
  return input.trim() === confirmationCode(address);
}

export type ChangeRow = { field: string; before: string; after: string };

export function beforeAfter(target: ProtectTarget, current: Address, guard: Address, authorityPda: Address): ChangeRow[] {
  const field = target.kind === "program" ? "Upgrade authority" : authorityLabel(target.authorityType);
  return [
    { field, before: `${current} (ví của bạn, Ed25519)`, after: `${authorityPda} (Authority PDA của Guard)` },
    { field: "Ai đổi được về sau", before: "Riêng ví này, ngay lập tức", after: `Operator sau time lock; guardian huỷ/lockdown được (Guard ${guard})` },
  ];
}

export type Verification =
  | { status: "protected"; authorityPda: Address; live: LiveAuthority }
  | { status: "not_protected"; holder: Address | null; live: LiveAuthority };

/** AC5: đọc lại chain sau khi gửi; "protected" khi authority đúng bằng Authority PDA của Guard. */
export async function verifyProtected(rpc: CountedRpc, target: ProtectTarget, authorityPda: Address): Promise<Verification> {
  const live = await readLiveAuthority(rpc, target.address);
  let holder: Address | null = null;
  if (target.kind === "program" && live.kind === "program_upgradeable") holder = live.upgradeAuthority;
  if (target.kind === "mint" && live.kind === "mint") holder = mintHolder(live, target.authorityType);
  return holder === authorityPda ? { status: "protected", authorityPda, live } : { status: "not_protected", holder, live };
}

export function explorerUrl(address: string, cluster = process.env.NEXT_PUBLIC_CLUSTER || "devnet"): string {
  const suffix = cluster === "mainnet-beta" ? "" : `?cluster=${cluster}`;
  return `https://explorer.solana.com/address/${address}${suffix}`;
}

export function explorerTxUrl(signature: string, cluster = process.env.NEXT_PUBLIC_CLUSTER || "devnet"): string {
  return explorerUrl(signature, cluster).replace("/address/", "/tx/");
}

/** Đọc một Guard (1 credit); kiểm owner là program Authority Guard và discriminator đúng. */
export async function loadGuard(rpc: CountedRpc, address: Address): Promise<Guard | null> {
  const { value } = await rpc.getMultipleAccounts([address], { encoding: "base64" }).send();
  const account = value[0];
  if (!account || account.owner !== AUTHORITY_GUARD_PROGRAM_ADDRESS) return null;
  const data = getBase64Encoder().encode(account.data[0]);
  const discriminator = getGuardDiscriminatorBytes();
  if (data.length !== getGuardSize() || !discriminator.every((byte, i) => data[i] === byte)) return null;
  return getGuardDecoder().decode(data);
}
