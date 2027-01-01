// Test-only helper: builds and sends Authority Guard instructions to a LOCAL validator so the
// watcher can be checked against accounts written by the real program. The bot itself never signs.
import { createHash } from "node:crypto";
import {
  AccountRole, address, appendTransactionMessageInstructions, createSolanaRpc, createTransactionMessage,
  generateKeyPairSigner, getAddressEncoder, getBase64EncodedWireTransaction, getSignatureFromTransaction,
  lamports, pipe, setTransactionMessageFeePayerSigner, setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners, type Address, type IInstruction, type KeyPairSigner,
} from "@solana/kit";
import { authorityAddress, guardAddress, proposalAddress } from "../src/guard-account.js";
import { programDataAddress } from "../src/dependencies.js";

export const GUARD_PROGRAM = address("AphJc8Kn29j1G2z3JihC2cNAnza7hbHiCnc4DUKfJJwf");
const SYSTEM = address("11111111111111111111111111111111");
const LOADER = address("BPFLoaderUpgradeab1e11111111111111111111111");
export const RENT = address("SysvarRent111111111111111111111111111111111");
export const CLOCK = address("SysvarC1ock11111111111111111111111111111111");

const enc = getAddressEncoder();
const key = (a: Address) => Buffer.from(enc.encode(a));
const u8 = (v: number) => Buffer.from([v]);
const u32 = (v: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b; };
const u64 = (v: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(v); return b; };
const i64 = (v: bigint) => { const b = Buffer.alloc(8); b.writeBigInt64LE(v); return b; };
const option = <T>(v: T | null | undefined, write: (x: T) => Buffer) =>
  v === null || v === undefined ? u8(0) : Buffer.concat([u8(1), write(v)]);
const global = (name: string) => createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);

export type Action =
  | { kind: "Noop" }
  | { kind: "UpgradeProgram"; program: Address; buffer: Address; spill: Address }
  | { kind: "SetProgramAuthority"; program: Address; new_authority: Address }
  | { kind: "SetTokenAuthority"; mint: Address; authority_type: 0 | 1 | 2; new_authority: Address | null }
  | { kind: "UpdateConfig"; operator?: Address; guardians?: Address[]; threshold?: number;
      operator_delay?: bigint; guardian_delay?: bigint; fast_track_threshold?: number }
  | { kind: "Unlock"; new_operator: Address | null };

function action(a: Action): Buffer {
  switch (a.kind) {
    case "Noop": return u8(0);
    case "UpgradeProgram": return Buffer.concat([u8(1), key(a.program), key(a.buffer), key(a.spill)]);
    case "SetProgramAuthority": return Buffer.concat([u8(2), key(a.program), key(a.new_authority)]);
    case "SetTokenAuthority":
      return Buffer.concat([u8(3), key(a.mint), u8(a.authority_type), option(a.new_authority, key)]);
    case "UpdateConfig":
      return Buffer.concat([u8(4), option(a.operator, key),
        option(a.guardians, (list) => Buffer.concat([u32(list.length), ...list.map(key)])),
        option(a.threshold, u8), option(a.operator_delay, i64), option(a.guardian_delay, i64), option(a.fast_track_threshold, u8)]);
    case "Unlock": return Buffer.concat([u8(5), option(a.new_operator, key)]);
  }
}

const meta = (a: Address, role: AccountRole) => ({ address: a, role });
const ix = (programAddress: Address, accounts: ReturnType<typeof meta>[], data: Buffer): IInstruction =>
  ({ programAddress, accounts, data: new Uint8Array(data) });

export class GuardChain {
  readonly rpc;
  constructor(url: string) {
    this.rpc = createSolanaRpc(url);
  }

  async funded(sol = 10n) {
    const signer = await generateKeyPairSigner();
    const sig = await this.rpc.requestAirdrop(signer.address, lamports(sol * 1_000_000_000n)).send();
    await this.confirm(sig);
    return signer;
  }

  async confirm(signature: string) {
    for (let i = 0; i < 120; i++) {
      const { value } = await this.rpc.getSignatureStatuses([signature as never]).send();
      const status = value[0];
      if (status?.err) throw new Error(`Transaction failed: ${JSON.stringify(status.err, (_, v) => typeof v === "bigint" ? Number(v) : v)}`);
      if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") return;
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error("Transaction not confirmed");
  }

  async send(payer: KeyPairSigner, instructions: IInstruction[]) {
    const { value: blockhash } = await this.rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
    const message = pipe(createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayerSigner(payer, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
      (m) => appendTransactionMessageInstructions(instructions, m));
    const signed = await signTransactionMessageWithSigners(message);
    await this.rpc.sendTransaction(getBase64EncodedWireTransaction(signed), { encoding: "base64" }).send();
    await this.confirm(getSignatureFromTransaction(signed));
  }

  async initGuard(creator: KeyPairSigner, guardId: bigint, p: {
    operator: Address; guardians: Address[]; threshold: number; operatorDelay: bigint; guardianDelay: bigint; fastTrack?: number;
  }) {
    const guard = await guardAddress(GUARD_PROGRAM, creator.address, guardId);
    const data = Buffer.concat([global("init_guard"), u64(guardId), key(p.operator), u32(p.guardians.length),
      ...p.guardians.map(key), u8(p.threshold), i64(p.operatorDelay), i64(p.guardianDelay), u8(p.fastTrack ?? 0)]);
    await this.send(creator, [ix(GUARD_PROGRAM, [
      { ...meta(creator.address, AccountRole.WRITABLE_SIGNER), signer: creator } as never,
      meta(guard, AccountRole.WRITABLE), meta(SYSTEM, AccountRole.READONLY)], data)]);
    return guard;
  }

  async propose(guard: Address, index: bigint, proposer: KeyPairSigner, a: Action, remaining: Address[] = []) {
    const proposal = await proposalAddress(GUARD_PROGRAM, guard, index);
    await this.send(proposer, [ix(GUARD_PROGRAM, [
      meta(guard, AccountRole.WRITABLE), meta(proposal, AccountRole.WRITABLE),
      { ...meta(proposer.address, AccountRole.WRITABLE_SIGNER), signer: proposer } as never,
      { ...meta(proposer.address, AccountRole.WRITABLE_SIGNER), signer: proposer } as never,
      meta(SYSTEM, AccountRole.READONLY), ...remaining.map((r) => meta(r, AccountRole.READONLY))],
    Buffer.concat([global("propose"), action(a)]))]);
    return proposal;
  }

  async vote(name: "approve" | "cancel", guard: Address, index: bigint, signer: KeyPairSigner) {
    const proposal = await proposalAddress(GUARD_PROGRAM, guard, index);
    await this.send(signer, [ix(GUARD_PROGRAM, [meta(guard, AccountRole.READONLY), meta(proposal, AccountRole.WRITABLE),
      { ...meta(signer.address, AccountRole.READONLY_SIGNER), signer } as never], global(name))]);
  }

  async lockdown(guard: Address, guardian: KeyPairSigner) {
    await this.send(guardian, [ix(GUARD_PROGRAM, [meta(guard, AccountRole.WRITABLE),
      { ...meta(guardian.address, AccountRole.READONLY_SIGNER), signer: guardian } as never], global("lockdown"))]);
  }

  /** `writable`/`readonly`: remaining accounts the action needs (the program finds them by address). */
  async execute(guard: Address, index: bigint, payer: KeyPairSigner, writable: Address[] = [], readonly: Address[] = []) {
    const proposal = await proposalAddress(GUARD_PROGRAM, guard, index);
    await this.send(payer, [ix(GUARD_PROGRAM, [meta(guard, AccountRole.WRITABLE), meta(proposal, AccountRole.WRITABLE),
      meta(await authorityAddress(GUARD_PROGRAM, guard), AccountRole.READONLY),
      ...writable.map((a) => meta(a, AccountRole.WRITABLE)), ...readonly.map((a) => meta(a, AccountRole.READONLY))],
    global("execute"))]);
  }

  /** Loader v3 buffer holding `elf`, written by `payer`; authority handed to `authority` at the end if given. */
  async buffer(payer: KeyPairSigner, elf: Uint8Array, authority?: Address) {
    const buffer = await generateKeyPairSigner();
    const space = 37n + BigInt(elf.length);
    const rent = await this.rpc.getMinimumBalanceForRentExemption(space).send();
    const signer = { ...meta(payer.address, AccountRole.READONLY_SIGNER), signer: payer } as never;
    await this.send(payer, [
      ix(SYSTEM, [{ ...meta(payer.address, AccountRole.WRITABLE_SIGNER), signer: payer } as never,
        { ...meta(buffer.address, AccountRole.WRITABLE_SIGNER), signer: buffer } as never],
      Buffer.concat([u32(0), u64(rent), u64(space), key(LOADER)])),
      ix(LOADER, [meta(buffer.address, AccountRole.WRITABLE), meta(payer.address, AccountRole.READONLY)], u32(0)),
    ]);
    const chunk = 900;
    const writes: Promise<void>[] = [];
    for (let offset = 0; offset < elf.length; offset += chunk) {
      const bytes = Buffer.from(elf.subarray(offset, offset + chunk));
      writes.push(this.send(payer, [ix(LOADER, [meta(buffer.address, AccountRole.WRITABLE), signer],
        Buffer.concat([u32(1), u32(offset), u64(BigInt(bytes.length)), bytes]))]));
      if (writes.length === 10) await Promise.all(writes.splice(0));
    }
    await Promise.all(writes);
    if (authority) {
      await this.send(payer, [ix(LOADER, [meta(buffer.address, AccountRole.WRITABLE), signer,
        meta(authority, AccountRole.READONLY)], u32(4))]);
    }
    return buffer.address;
  }

  /** Deploys `elf` as an upgradeable program whose upgrade authority is `payer`. */
  async deploy(payer: KeyPairSigner, elf: Uint8Array) {
    const buffer = await this.buffer(payer, elf);
    const program = await generateKeyPairSigner();
    const programData = await programDataAddress(program.address);
    const rent = await this.rpc.getMinimumBalanceForRentExemption(36n).send();
    const signer = { ...meta(payer.address, AccountRole.WRITABLE_SIGNER), signer: payer } as never;
    await this.send(payer, [
      ix(SYSTEM, [signer, { ...meta(program.address, AccountRole.WRITABLE_SIGNER), signer: program } as never],
        Buffer.concat([u32(0), u64(rent), u64(36n), key(LOADER)])),
      ix(LOADER, [signer, meta(programData, AccountRole.WRITABLE), meta(program.address, AccountRole.WRITABLE),
        meta(buffer, AccountRole.WRITABLE), meta(RENT, AccountRole.READONLY), meta(CLOCK, AccountRole.READONLY),
        meta(SYSTEM, AccountRole.READONLY), { ...meta(payer.address, AccountRole.READONLY_SIGNER), signer: payer } as never],
      Buffer.concat([u32(2), u64(BigInt(elf.length))])),
    ]);
    return { program: program.address, programData };
  }

  /** Current upgrade authority signs to move the program under the Guard (adopt_program). */
  async adoptProgram(guard: Address, program: Address, current: KeyPairSigner) {
    await this.send(current, [ix(GUARD_PROGRAM, [meta(guard, AccountRole.READONLY), meta(program, AccountRole.READONLY),
      meta(await programDataAddress(program), AccountRole.WRITABLE),
      { ...meta(current.address, AccountRole.READONLY_SIGNER), signer: current } as never,
      meta(await authorityAddress(GUARD_PROGRAM, guard), AccountRole.READONLY), meta(LOADER, AccountRole.READONLY)],
    global("adopt_program"))]);
  }

  /** An upgrade buffer whose authority is the Guard's Authority PDA ("frozen" as propose requires). */
  async frozenBuffer(guard: Address, payer: KeyPairSigner) {
    const buffer = await generateKeyPairSigner();
    const space = 37n + 16n;
    const rent = await this.rpc.getMinimumBalanceForRentExemption(space).send();
    const pda = await authorityAddress(GUARD_PROGRAM, guard);
    await this.send(payer, [
      ix(SYSTEM, [{ ...meta(payer.address, AccountRole.WRITABLE_SIGNER), signer: payer } as never,
        { ...meta(buffer.address, AccountRole.WRITABLE_SIGNER), signer: buffer } as never],
      Buffer.concat([u32(0), u64(rent), u64(space), key(LOADER)])),
      ix(LOADER, [meta(buffer.address, AccountRole.WRITABLE), meta(payer.address, AccountRole.READONLY)], u32(0)),
      ix(LOADER, [meta(buffer.address, AccountRole.WRITABLE),
        { ...meta(payer.address, AccountRole.READONLY_SIGNER), signer: payer } as never,
        meta(pda, AccountRole.READONLY)], u32(4)),
    ]);
    return buffer.address;
  }

  async raw(addr: Address) {
    const { value } = await this.rpc.getAccountInfo(addr, { encoding: "base64", commitment: "confirmed" }).send();
    if (!value) throw new Error(`Missing account ${addr}`);
    return { owner: value.owner, data: value.data[0] };
  }
}
