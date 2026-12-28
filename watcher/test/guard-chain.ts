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

export const GUARD_PROGRAM = address("AphJc8Kn29j1G2z3JihC2cNAnza7hbHiCnc4DUKfJJwf");
const SYSTEM = address("11111111111111111111111111111111");
const LOADER = address("BPFLoaderUpgradeab1e11111111111111111111111");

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
      operator_delay?: bigint; guardian_delay?: bigint }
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
        option(a.threshold, u8), option(a.operator_delay, i64), option(a.guardian_delay, i64)]);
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
    operator: Address; guardians: Address[]; threshold: number; operatorDelay: bigint; guardianDelay: bigint;
  }) {
    const guard = await guardAddress(GUARD_PROGRAM, creator.address, guardId);
    const data = Buffer.concat([global("init_guard"), u64(guardId), key(p.operator), u32(p.guardians.length),
      ...p.guardians.map(key), u8(p.threshold), i64(p.operatorDelay), i64(p.guardianDelay)]);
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

  async execute(guard: Address, index: bigint, payer: KeyPairSigner) {
    const proposal = await proposalAddress(GUARD_PROGRAM, guard, index);
    await this.send(payer, [ix(GUARD_PROGRAM, [meta(guard, AccountRole.WRITABLE), meta(proposal, AccountRole.WRITABLE),
      meta(await authorityAddress(GUARD_PROGRAM, guard), AccountRole.READONLY)], global("execute"))]);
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
