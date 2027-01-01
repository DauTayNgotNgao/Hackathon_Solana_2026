import { address, getAddressDecoder, unwrapOption, type Address } from "@solana/kit";
import { getMintDecoder, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { getExtensionDecoder, TOKEN_2022_PROGRAM_ADDRESS } from "@solana-program/token-2022";

export const loaderV3 = address("BPFLoaderUpgradeab1e11111111111111111111111");
export interface Account {
  owner: Address;
  data: Uint8Array;
}

function loaderHeader(account: Account, tag: 1 | 3, length: number) {
  const bytes = Buffer.from(account.data.buffer, account.data.byteOffset, account.data.byteLength);
  if (account.owner !== loaderV3 || bytes.length < length || bytes.readUInt32LE(0) !== tag) {
    throw new Error("Invalid loader account");
  }
  const flag = bytes[length - 33];
  if (flag > 1) throw new Error("Invalid authority option");
  const authority = flag === 1 ? getAddressDecoder().decode(bytes.subarray(length - 32, length)) : null;
  return { bytes, authority };
}

export function decodeProgramData(account: Account) {
  const { bytes, authority } = loaderHeader(account, 3, 45);
  return { slot: bytes.readBigUInt64LE(4), authority, payload: bytes.subarray(45) };
}

export function decodeBuffer(account: Account) {
  const { bytes, authority } = loaderHeader(account, 1, 37);
  return { authority, payload: bytes.subarray(37) };
}

/** Quyền trong extension của Token-2022 mà Authority Guard giữ được (G7): tên vai trò theo `TokenAuthority`. */
export const EXTENSION_ROLES = {
  close_mint: "CloseMint", transfer_fee_config: "TransferFeeConfig", withheld_withdraw: "WithheldWithdraw",
  interest_rate: "InterestRate", transfer_hook: "TransferHookProgramId", metadata_pointer: "MetadataPointer",
  group_pointer: "GroupPointer", group_member_pointer: "GroupMemberPointer", scaled_ui_amount: "ScaledUiAmount",
  pause: "Pause", confidential_transfer_mint: "ConfidentialTransferMint",
  confidential_transfer_fee: "ConfidentialTransferFeeConfig",
  permissioned_burn: "PermissionedBurn", token_metadata: "TokenMetadata", token_group: "TokenGroup",
} as const;
export type ExtensionRole = keyof typeof EXTENSION_ROLES;

/** Trường authority của từng extension, theo bộ giải mã của @solana-program/token-2022. */
const EXTENSION_FIELDS: Record<string, [string, ExtensionRole][]> = {
  TransferFeeConfig: [["transferFeeConfigAuthority", "transfer_fee_config"], ["withdrawWithheldAuthority", "withheld_withdraw"]],
  MintCloseAuthority: [["closeAuthority", "close_mint"]],
  ConfidentialTransferMint: [["authority", "confidential_transfer_mint"]],
  InterestBearingConfig: [["rateAuthority", "interest_rate"]],
  TransferHook: [["authority", "transfer_hook"]],
  ConfidentialTransferFee: [["authority", "confidential_transfer_fee"]],
  MetadataPointer: [["authority", "metadata_pointer"]],
  GroupPointer: [["authority", "group_pointer"]],
  GroupMemberPointer: [["authority", "group_member_pointer"]],
  ScaledUiAmountConfig: [["authority", "scaled_ui_amount"]],
  TokenMetadata: [["updateAuthority", "token_metadata"]],
  TokenGroup: [["updateAuthority", "token_group"]],
};
/** Loại extension mà @solana-program/token-2022 0.4.1 chưa giải mã: vai trò, cỡ dữ liệu; authority là 32 byte đầu. */
const RAW_EXTENSIONS: Record<number, [ExtensionRole, number]> = { 26: ["pause", 33], 28: ["permissioned_burn", 32] };
const NO_KEY = "11111111111111111111111111111111";

function authorityValue(value: unknown): Address | null {
  const key = value && typeof value === "object" && "__option" in value
    ? unwrapOption(value as Parameters<typeof unwrapOption>[0]) : value;
  return typeof key === "string" && key !== NO_KEY ? key as Address : null;
}

// The base layout is shared. Extended mints reserve bytes 82..164 before the Mint discriminator.
function mintExtensions(bytes: Buffer) {
  if (bytes.length < 166 || bytes.length === 355 || bytes[165] !== 1 || bytes.subarray(82, 165).some(Boolean)) {
    throw new Error("Invalid Token-2022 mint layout");
  }
  const seen = new Set<number>();
  let permanentDelegate: Address | null = null;
  const extensions: Partial<Record<ExtensionRole, Address | null>> = {};
  let offset = 166;
  while (offset < bytes.length) {
    if (bytes[offset] === 0 && !bytes.subarray(offset).some(Boolean)) break;
    if (offset + 4 > bytes.length) throw new Error("Truncated mint extension");
    const kind = bytes.readUInt16LE(offset);
    const end = offset + 4 + bytes.readUInt16LE(offset + 2);
    if (seen.has(kind) || end > bytes.length || [0, 2, 5, 7, 8, 11, 13, 15, 17].includes(kind)) {
      throw new Error("Invalid mint extension");
    }
    const raw = RAW_EXTENSIONS[kind];
    if (raw) {
      if (end - offset - 4 !== raw[1]) throw new Error("Invalid mint extension size");
      extensions[raw[0]] = authorityValue(getAddressDecoder().decode(bytes.subarray(offset + 4, offset + 36)));
      seen.add(kind);
      offset = end;
      continue;
    }
    const [entry, consumed] = getExtensionDecoder().read(bytes.subarray(offset, end), 0);
    if (offset + consumed !== end) throw new Error("Invalid mint extension size");
    if (entry.__kind === "PermanentDelegate") permanentDelegate = entry.delegate;
    for (const [field, role] of EXTENSION_FIELDS[entry.__kind] ?? []) {
      extensions[role] = authorityValue((entry as unknown as Record<string, unknown>)[field]);
    }
    seen.add(kind);
    offset = end;
  }
  return { permanentDelegate, extensions };
}

export function decodeMint({ owner, data }: Account) {
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const extended = owner === TOKEN_2022_PROGRAM_ADDRESS;
  if ((!extended && owner !== TOKEN_PROGRAM_ADDRESS) || bytes.length < 82 || (!extended && bytes.length !== 82)) {
    throw new Error("Invalid mint owner or length");
  }
  if (bytes[45] !== 1 || bytes.readUInt32LE(0) > 1 || bytes.readUInt32LE(46) > 1) {
    throw new Error("Invalid mint initialization or authority option");
  }
  const mint = getMintDecoder().decode(bytes.subarray(0, 82));
  return {
    mint: unwrapOption(mint.mintAuthority),
    freeze: unwrapOption(mint.freezeAuthority),
    ...(() => {
      const ext = bytes.length === 82 ? undefined : mintExtensions(bytes);
      return { permanent_delegate: ext?.permanentDelegate ?? null, extensions: ext?.extensions ?? {} };
    })(),
    supply: mint.supply,
    decimals: mint.decimals,
  };
}
