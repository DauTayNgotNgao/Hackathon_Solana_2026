import { createHash } from "node:crypto";
import {
  getAddressDecoder, getAddressEncoder, getProgramDerivedAddress, type Address,
} from "@solana/kit";
import type { Account } from "./decode.js";
import { validateGuard, type Guard, type Proposal } from "./guard-fixture.js";

// Byte layout of Authority Guard accounts: docs/data-contract.md §3 (the IDL is the source of truth).
// Tests compare these decoders with accounts written by the real program (test/fixtures/guard-accounts.json).

export const GUARD_SIZE = 274;
export const PROPOSAL_SIZE = 334;
const MAX_GUARDIANS = 5;
const ACTIONS = ["Noop", "UpgradeProgram", "SetProgramAuthority", "SetTokenAuthority", "UpdateConfig", "Unlock"];
// Thứ tự `TokenAuthority` của Guard (docs/data-contract.md §3). Từ CloseMint trở đi thêm ngày 28/12/2026.
const TOKEN_AUTHORITIES = [
  "MintTokens", "FreezeAccount", "PermanentDelegate", "CloseMint", "TransferFeeConfig", "WithheldWithdraw",
  "InterestRate", "TransferHookProgramId", "MetadataPointer", "GroupPointer", "GroupMemberPointer", "ScaledUiAmount",
  "Pause", "ConfidentialTransferMint", "ConfidentialTransferFeeConfig",
  "PermissionedBurn", "TokenMetadata", "TokenGroup",
];

function discriminator(name: string) {
  return createHash("sha256").update(`account:${name}`).digest().subarray(0, 8);
}
const GUARD_TAG = discriminator("Guard");
const PROPOSAL_TAG = discriminator("Proposal");
const zero = "11111111111111111111111111111111";

class Reader {
  constructor(private readonly bytes: Buffer, public offset: number) {}
  private take(length: number) {
    if (this.offset + length > this.bytes.length) throw new Error("Truncated Guard account");
    const slice = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    return slice;
  }
  u8() { return this.take(1)[0]; }
  u32() { return this.take(4).readUInt32LE(0); }
  u64() { return this.take(8).readBigUInt64LE(0); }
  i64() { return this.take(8).readBigInt64LE(0); }
  bool() {
    const value = this.u8();
    if (value > 1) throw new Error("Invalid bool");
    return value === 1;
  }
  address(): Address { return getAddressDecoder().decode(this.take(32)); }
  option<T>(read: () => T): T | null {
    const tag = this.u8();
    if (tag > 1) throw new Error("Invalid option");
    return tag === 1 ? read() : null;
  }
}

function bytesOf({ data }: Account) {
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
}

function checkAccount(account: Account, program: Address, size: number, tag: Buffer) {
  const bytes = bytesOf(account);
  if (account.owner !== program) throw new Error("Guard account owner mismatch");
  if (bytes.length !== size || !bytes.subarray(0, 8).equals(tag)) throw new Error("Invalid Guard account type");
  return bytes;
}

/** Guard account (274 bytes). `at` is the address that was read, used to reject a wrong account. */
export function decodeGuard(at: Address, account: Account, program: Address): Guard {
  const bytes = checkAccount(account, program, GUARD_SIZE, GUARD_TAG);
  const r = new Reader(bytes, 8);
  const creator = r.address();
  const guard_id = r.u64();
  const operator = r.address();
  const slots = Array.from({ length: MAX_GUARDIANS }, () => r.address());
  const guardian_count = r.u8();
  const guardian_threshold = r.u8();
  const operator_delay = r.i64();
  const guardian_delay = r.i64();
  const mode = r.u8();
  const mode_epoch = r.u32();
  const proposal_count = r.u64();
  const authority_bump = r.u8();
  const bump = r.u8();
  const fast_track_threshold = r.u8();
  if (mode > 1 || guardian_count > MAX_GUARDIANS) throw new Error("Invalid Guard state");
  // Empty guardian slots are all zero; anything else means the layout changed.
  if (slots.slice(guardian_count).some((slot) => slot !== zero)) throw new Error("Invalid guardian slots");
  const guard: Guard = {
    address: at, creator, guard_id, operator, guardians: slots.slice(0, guardian_count), guardian_count,
    guardian_threshold, operator_delay, guardian_delay, mode: mode as 0 | 1, mode_epoch, proposal_count,
    authority_bump, bump, fast_track_threshold,
  };
  validateGuard(guard);
  return guard;
}

function decodeAction(r: Reader): Proposal["action"] {
  const tag = r.u8();
  const name = ACTIONS[tag];
  switch (name) {
    case "Noop":
      return { name, params: {} };
    case "UpgradeProgram":
      return { name, params: { program: r.address(), buffer: r.address(), spill: r.address() } };
    case "SetProgramAuthority":
      return { name, params: { program: r.address(), new_authority: r.address() } };
    case "SetTokenAuthority": {
      const mint = r.address();
      const kind = TOKEN_AUTHORITIES[r.u8()];
      if (!kind) throw new Error("Invalid token authority");
      return { name, params: { mint, authority_type: kind, new_authority: r.option(() => r.address()) } };
    }
    case "UpdateConfig": {
      // Only fields that change are present, named as in watcher expectations.
      const params: Record<string, unknown> = {};
      const operator = r.option(() => r.address());
      const guardians = r.option(() => {
        const length = r.u32();
        if (length > MAX_GUARDIANS) throw new Error("Invalid guardian list");
        return Array.from({ length }, () => r.address());
      });
      const threshold = r.option(() => r.u8());
      const operatorDelay = r.option(() => r.i64());
      const guardianDelay = r.option(() => r.i64());
      const fastTrack = r.option(() => r.u8());
      if (operator !== null) params.operator = operator;
      if (guardians !== null) params.guardians = guardians;
      if (threshold !== null) params.threshold = BigInt(threshold);
      if (operatorDelay !== null) params.operator_delay = operatorDelay;
      if (guardianDelay !== null) params.guardian_delay = guardianDelay;
      if (fastTrack !== null) params.fast_track_threshold = BigInt(fastTrack);
      return { name, params };
    }
    case "Unlock":
      return { name, params: { new_operator: r.option(() => r.address()) } };
    default:
      throw new Error("Unknown Guard action");
  }
}

/** Proposal account (334 bytes). The rest after `action` must be zero. */
export function decodeProposal(account: Account, program: Address): Proposal {
  const bytes = checkAccount(account, program, PROPOSAL_SIZE, PROPOSAL_TAG);
  const r = new Reader(bytes, 8);
  const guard = r.address();
  const index = r.u64();
  const proposer = r.address();
  const by_guardian = r.bool();
  const mode_epoch = r.u32();
  const created_at = r.i64();
  const eta = r.i64();
  const approvals = r.u8();
  const status = r.u8();
  const fast_track = r.bool();
  const executed_at = r.i64();
  r.u8(); // bump
  const action = decodeAction(r);
  if (status > 2 || approvals > 31) throw new Error("Invalid Proposal state");
  if (bytes.subarray(r.offset).some(Boolean)) throw new Error("Invalid Proposal padding");
  return {
    guard, index, proposer, by_guardian, mode_epoch, action, created_at, eta, approvals,
    status: status as 0 | 1 | 2, fast_track, executed_at,
  };
}

function indexBytes(index: bigint) {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(index);
  return bytes;
}

export async function proposalAddress(program: Address, guard: Address, index: bigint) {
  const [pda] = await getProgramDerivedAddress({
    programAddress: program,
    seeds: ["proposal", getAddressEncoder().encode(guard), indexBytes(index)],
  });
  return pda;
}

export async function guardAddress(program: Address, creator: Address, guardId: bigint) {
  const [pda] = await getProgramDerivedAddress({
    programAddress: program,
    seeds: ["guard", getAddressEncoder().encode(creator), indexBytes(guardId)],
  });
  return pda;
}

export async function authorityAddress(program: Address, guard: Address) {
  const [pda] = await getProgramDerivedAddress({
    programAddress: program, seeds: ["authority", getAddressEncoder().encode(guard)],
  });
  return pda;
}
