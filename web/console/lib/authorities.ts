/**
 * Đọc authority trực tiếp từ chain (plan mục 4). Tối đa 2 lời gọi `getMultipleAccounts` mỗi lần tra:
 * account đích, rồi `dataSlice` 41 byte của ProgramData nếu là program upgradeable.
 */
import { TokenAuthority } from "@quantum-exposure/authority-guard-client";
import { getAddressDecoder, getBase64Encoder, isAddress, type Address } from "@solana/kit";
import type { CountedRpc } from "./rpc";

export const LOADER_V1 = "BPFLoader1111111111111111111111111111111111" as Address;
export const LOADER_V2 = "BPFLoader2111111111111111111111111111111111" as Address;
export const LOADER_V3 = "BPFLoaderUpgradeab1e11111111111111111111111" as Address;
export const LOADER_V4 = "LoaderV411111111111111111111111111111111111" as Address;
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" as Address;
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" as Address;

/** ProgramData từ offset 4: slot (8) + Option tag (1) + authority (32). */
export const PROGRAMDATA_SLICE = { offset: 4, length: 41 } as const;

export type LiveAuthority =
  | { kind: "not_found"; address: Address }
  | { kind: "program_upgradeable"; address: Address; programdata: Address; upgradeAuthority: Address | null; lastDeploySlot: bigint }
  | { kind: "program_upgradeable_missing_data"; address: Address; programdata: Address }
  | { kind: "program_immutable"; address: Address; loader: Address }
  | {
      kind: "mint";
      address: Address;
      tokenProgram: Address;
      mintAuthority: Address | null;
      freezeAuthority: Address | null;
      permanentDelegate: Address | null;
      otherAuthorities: OtherAuthority[];
      supply: bigint;
      decimals: number;
    }
  | { kind: "other"; address: Address; owner: Address; executable: boolean };

const addressDecoder = getAddressDecoder();

function readAddress(data: Uint8Array, offset: number): Address {
  return addressDecoder.decode(data.subarray(offset, offset + 32));
}

function u32(data: Uint8Array, offset: number): number {
  return new DataView(data.buffer, data.byteOffset).getUint32(offset, true);
}

function u64(data: Uint8Array, offset: number): bigint {
  return new DataView(data.buffer, data.byteOffset).getBigUint64(offset, true);
}

/** Account program của loader v3: tag 2, rồi địa chỉ ProgramData. */
export function decodeProgramAccount(data: Uint8Array): Address | null {
  if (data.length < 36 || u32(data, 0) !== 2) return null;
  return readAddress(data, 4);
}

/** 41 byte `PROGRAMDATA_SLICE`: slot, rồi Option<authority>. */
export function decodeProgramDataSlice(slice: Uint8Array): { lastDeploySlot: bigint; upgradeAuthority: Address | null } {
  if (slice.length < 41) throw new Error("ProgramData slice is too short");
  return {
    lastDeploySlot: u64(slice, 0),
    upgradeAuthority: slice[8] === 1 ? readAddress(slice, 9) : null,
  };
}

function coption(data: Uint8Array, offset: number): Address | null {
  return u32(data, offset) === 1 ? readAddress(data, offset + 4) : null;
}

const MINT_LEN = 82;
const ACCOUNT_TYPE_OFFSET = 165;
const ACCOUNT_TYPE_MINT = 1;
const EXTENSION_PERMANENT_DELEGATE = 12;
const NO_KEY = "11111111111111111111111111111111" as Address;

/** Một quyền nằm trong extension của mint Token-2022. `authority` là kiểu quyền tương ứng của Authority Guard. */
export type OtherAuthority = { extension: string; label: string; holder: Address; authority: TokenAuthority };

/**
 * Extension của mint có authority, theo `ExtensionType` của Token-2022. Mỗi authority là 32 byte
 * (OptionalNonZeroPubkey: toàn số 0 là không có), lần lượt từ đầu phần dữ liệu của extension.
 */
const EXTENSION_AUTHORITIES: Record<number, { extension: string; fields: { label: string; authority: TokenAuthority }[] }> = {
  1: {
    extension: "TransferFeeConfig",
    fields: [
      { label: "change the transfer fee", authority: TokenAuthority.TransferFeeConfig },
      { label: "withdraw withheld fees", authority: TokenAuthority.WithheldWithdraw },
    ],
  },
  3: { extension: "MintCloseAuthority", fields: [{ label: "close the mint when supply is 0, then create a different mint at the same address", authority: TokenAuthority.CloseMint }] },
  4: { extension: "ConfidentialTransferMint", fields: [{ label: "change the confidential transfer settings", authority: TokenAuthority.ConfidentialTransferMint }] },
  10: { extension: "InterestBearingConfig", fields: [{ label: "change the displayed interest rate", authority: TokenAuthority.InterestRate }] },
  14: { extension: "TransferHook", fields: [{ label: "change the program that runs on every transfer", authority: TokenAuthority.TransferHookProgramId }] },
  16: { extension: "ConfidentialTransferFee", fields: [{ label: "change the key that withdraws confidential fees", authority: TokenAuthority.ConfidentialTransferFeeConfig }] },
  18: { extension: "MetadataPointer", fields: [{ label: "change where metadata is stored", authority: TokenAuthority.MetadataPointer }] },
  19: { extension: "TokenMetadata", fields: [{ label: "change the token’s name, symbol and image", authority: TokenAuthority.TokenMetadata }] },
  20: { extension: "GroupPointer", fields: [{ label: "change where the group is stored", authority: TokenAuthority.GroupPointer }] },
  21: { extension: "TokenGroup", fields: [{ label: "change the group details", authority: TokenAuthority.TokenGroup }] },
  22: { extension: "GroupMemberPointer", fields: [{ label: "change where the member is stored", authority: TokenAuthority.GroupMemberPointer }] },
  25: { extension: "ScaledUiAmountConfig", fields: [{ label: "change the multiplier for displayed balances", authority: TokenAuthority.ScaledUiAmount }] },
  26: { extension: "PausableConfig", fields: [{ label: "pause all transfers, mints and burns", authority: TokenAuthority.Pause }] },
  28: { extension: "PermissionedBurn", fields: [{ label: "approve token burns", authority: TokenAuthority.PermissionedBurn }] },
};

/** Mint SPL Token / Token-2022, kèm các extension có authority (TLV sau byte loại account ở 165). */
export function decodeMint(data: Uint8Array): {
  mintAuthority: Address | null;
  freezeAuthority: Address | null;
  permanentDelegate: Address | null;
  otherAuthorities: OtherAuthority[];
  supply: bigint;
  decimals: number;
} | null {
  if (data.length < MINT_LEN || data[45] !== 1) return null;
  let permanentDelegate: Address | null = null;
  const otherAuthorities: OtherAuthority[] = [];
  if (data.length > ACCOUNT_TYPE_OFFSET && data[ACCOUNT_TYPE_OFFSET] === ACCOUNT_TYPE_MINT) {
    const view = new DataView(data.buffer, data.byteOffset);
    let at = ACCOUNT_TYPE_OFFSET + 1;
    while (at + 4 <= data.length) {
      const type = view.getUint16(at, true);
      const length = view.getUint16(at + 2, true);
      if (type === 0) break; // phần đệm
      if (at + 4 + length > data.length) break; // TLV hỏng: dừng, không đọc ra ngoài
      if (type === EXTENSION_PERMANENT_DELEGATE && length === 32) {
        const delegate = readAddress(data, at + 4);
        permanentDelegate = delegate === NO_KEY ? null : delegate;
      }
      const known = EXTENSION_AUTHORITIES[type];
      if (known) {
        known.fields.forEach(({ label, authority }, i) => {
          if (length < 32 * (i + 1)) return;
          const holder = readAddress(data, at + 4 + 32 * i);
          if (holder !== NO_KEY) otherAuthorities.push({ extension: known.extension, label, holder, authority });
        });
      }
      at += 4 + length;
    }
  }
  return {
    mintAuthority: coption(data, 0),
    supply: u64(data, 36),
    decimals: data[44],
    freezeAuthority: coption(data, 46),
    permanentDelegate,
    otherAuthorities,
  };
}

const base64 = getBase64Encoder();

type RawAccount = { owner: Address; executable: boolean; data: readonly [string, string] } | null;

async function fetchAccounts(
  rpc: CountedRpc,
  addresses: Address[],
  dataSlice?: { offset: number; length: number },
): Promise<Array<{ owner: Address; executable: boolean; data: Uint8Array } | null>> {
  const response = await rpc
    .getMultipleAccounts(addresses, { encoding: "base64", ...(dataSlice ? { dataSlice } : {}) })
    .send();
  return (response.value as unknown as RawAccount[]).map((account) =>
    account
      ? { owner: account.owner, executable: account.executable, data: new Uint8Array(base64.encode(account.data[0])) }
      : null,
  );
}

export async function readLiveAuthority(rpc: CountedRpc, address: string): Promise<LiveAuthority> {
  if (!isAddress(address)) throw new Error(`"${address}" is not a Solana address`);
  const [account] = await fetchAccounts(rpc, [address]);
  if (!account) return { kind: "not_found", address };

  if (account.owner === LOADER_V3) {
    const programdata = decodeProgramAccount(account.data);
    if (!programdata) return { kind: "other", address, owner: account.owner, executable: account.executable };
    const [data] = await fetchAccounts(rpc, [programdata], PROGRAMDATA_SLICE);
    if (!data || data.owner !== LOADER_V3) return { kind: "program_upgradeable_missing_data", address, programdata };
    return { kind: "program_upgradeable", address, programdata, ...decodeProgramDataSlice(data.data) };
  }
  if (account.executable && (account.owner === LOADER_V1 || account.owner === LOADER_V2)) {
    return { kind: "program_immutable", address, loader: account.owner };
  }
  if (account.owner === TOKEN_PROGRAM || account.owner === TOKEN_2022_PROGRAM) {
    const mint = decodeMint(account.data);
    if (mint) return { kind: "mint", address, tokenProgram: account.owner, ...mint };
  }
  return { kind: "other", address, owner: account.owner, executable: account.executable };
}
