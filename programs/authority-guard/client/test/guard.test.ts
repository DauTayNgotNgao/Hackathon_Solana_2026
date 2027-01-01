// Test client TypeScript trên LiteSVM (npm). Cần `anchor build` trước (target/deploy/authority_guard.so).
// Không cần mạng, không tốn credit RPC.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { FailedTransactionMetadata, LiteSVM } from "litesvm";
import {
  appendTransactionMessageInstructions,
  createTransactionMessage,
  generateKeyPairSigner,
  getAddressDecoder,
  getAddressEncoder,
  lamports,
  pipe,
  setTransactionMessageFeePayerSigner,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
import {
  AUTHORITY_GUARD_ERROR__STALE_PROPOSAL,
  AUTHORITY_GUARD_PROGRAM_ADDRESS,
  GUARD_OFFSETS,
  GUARD_SIZE,
  LOADER_V3,
  MODE_LOCKDOWN,
  PROPOSAL_OFFSETS,
  PROPOSAL_SIZE,
  STATUS_EXECUTED,
  approvalCount,
  decodeGuard,
  decodeProposal,
  executeRemainingAccounts,
  findAuthorityPda,
  findGuardPda,
  findProgramDataAddress,
  findProposalPda,
  getAdoptProgramInstruction,
  getApproveInstruction,
  getExecuteInstruction,
  getGuardEncoder,
  getGuardSize,
  getInitGuardInstructionAsync,
  getLockdownInstruction,
  getProposalEncoder,
  getProposeInstruction,
  proposalState,
  fastTrackVotes,
  AUTHORITY_GUARD_ERROR__TOO_EARLY,
  proposeRemainingAccounts,
  withRemainingAccounts,
  type ActionArgs,
} from "../src/index.js";

const SO = fileURLToPath(new URL("../../../../target/deploy/authority_guard.so", import.meta.url));
const DAY = 86_400n;
const START = 1_800_000_000n;

type Env = { svm: LiteSVM; payer: KeyPairSigner };

async function newEnv(): Promise<Env> {
  const svm = new LiteSVM();
  svm.addProgramFromFile(AUTHORITY_GUARD_PROGRAM_ADDRESS, SO);
  const clock = svm.getClock();
  clock.unixTimestamp = START;
  svm.setClock(clock);
  const payer = await generateKeyPairSigner();
  svm.airdrop(payer.address, lamports(100_000_000_000n));
  return { svm, payer };
}

function warp(env: Env, seconds: bigint) {
  const clock = env.svm.getClock();
  clock.unixTimestamp += seconds;
  clock.slot += 1n;
  env.svm.setClock(clock);
}

/** Gửi một giao dịch; trả về mã lỗi custom (nếu có), `null` nếu thành công. */
async function send(env: Env, instructions: Instruction[]): Promise<number | null> {
  const tx = await pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(env.payer, m),
    (m) => env.svm.setTransactionMessageLifetimeUsingLatestBlockhash(m),
    (m) => appendTransactionMessageInstructions(instructions, m),
    (m) => signTransactionMessageWithSigners(m),
  );
  const result = env.svm.sendTransaction(tx);
  env.svm.expireBlockhash();
  if (!(result instanceof FailedTransactionMetadata)) return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const inner = (result.err() as any).err?.();
  if (inner && typeof inner.code === "number") return inner.code;
  throw new Error(`giao dịch lỗi không phải lỗi custom: ${result.toString()}\n${result.meta().prettyLogs()}`);
}

function guardOf(env: Env, address: Address) {
  return decodeGuard({ ...env.svm.getAccount(address), address } as never).data;
}

function proposalOf(env: Env, address: Address) {
  return decodeProposal({ ...env.svm.getAccount(address), address } as never).data;
}

async function newGuard(env: Env, guardianCount: number, threshold: number, fastTrackThreshold = 0) {
  const creator = env.payer;
  const operator = await generateKeyPairSigner();
  const guardians = await Promise.all(Array.from({ length: guardianCount }, () => generateKeyPairSigner()));
  const [guard] = await findGuardPda({ creator: creator.address, guardId: 0n });
  const init = await getInitGuardInstructionAsync({
    creator,
    guardId: 0n,
    operator: operator.address,
    guardians: guardians.map((g) => g.address),
    guardianThreshold: threshold,
    operatorDelay: 2n * DAY,
    guardianDelay: 3_600n,
    fastTrackThreshold,
  });
  expect(await send(env, [init])).toBeNull();
  return { guard, operator, guardians };
}

async function propose(env: Env, guard: Address, proposer: KeyPairSigner, action: ActionArgs) {
  const index = guardOf(env, guard).proposalCount;
  const proposal = await findProposalPda(guard, index);
  const ix = withRemainingAccounts(
    getProposeInstruction({ guard, proposal, proposer, payer: env.payer, action }),
    proposeRemainingAccounts(action),
  );
  return { proposal, code: await send(env, [ix]) };
}

describe("hợp đồng byte (docs/data-contract.md mục 3)", () => {
  it("Guard: cỡ và offset khớp với encoder sinh từ IDL", () => {
    expect(getGuardSize()).toBe(GUARD_SIZE);
    const zero = "11111111111111111111111111111111" as Address;
    const bytes = getGuardEncoder().encode({
      creator: zero,
      guardId: 7n,
      operator: zero,
      guardians: [zero, zero, zero, zero, zero],
      guardianCount: 2,
      guardianThreshold: 1,
      operatorDelay: 86_400n,
      guardianDelay: 3_600n,
      mode: MODE_LOCKDOWN,
      modeEpoch: 0x01020304,
      proposalCount: 9n,
      authorityBump: 254,
      bump: 253,
      fastTrackThreshold: 4,
    });
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    expect(bytes.length).toBe(GUARD_SIZE);
    expect(view.getBigUint64(GUARD_OFFSETS.guardId, true)).toBe(7n);
    expect(bytes[GUARD_OFFSETS.guardianCount]).toBe(2);
    expect(view.getBigInt64(GUARD_OFFSETS.operatorDelay, true)).toBe(86_400n);
    expect(bytes[GUARD_OFFSETS.mode]).toBe(MODE_LOCKDOWN);
    expect(view.getUint32(GUARD_OFFSETS.modeEpoch, true)).toBe(0x01020304);
    expect(view.getBigUint64(GUARD_OFFSETS.proposalCount, true)).toBe(9n);
    expect(bytes[GUARD_OFFSETS.bump]).toBe(253);
    expect(bytes[GUARD_OFFSETS.fastTrackThreshold]).toBe(4);
  });

  it("Proposal: offset các trường cố định, action nằm cuối", () => {
    const zero = "11111111111111111111111111111111" as Address;
    const bytes = getProposalEncoder().encode({
      guard: zero,
      index: 3n,
      proposer: zero,
      byGuardian: true,
      modeEpoch: 5,
      createdAt: 11n,
      eta: 0x0a0b0c0dn,
      approvals: 0b101,
      status: STATUS_EXECUTED,
      fastTrack: true,
      executedAt: 12n,
      bump: 250,
      action: { __kind: "Unlock", newOperator: null },
    });
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    expect(view.getBigUint64(PROPOSAL_OFFSETS.index, true)).toBe(3n);
    expect(bytes[PROPOSAL_OFFSETS.byGuardian]).toBe(1);
    expect(view.getUint32(PROPOSAL_OFFSETS.modeEpoch, true)).toBe(5);
    expect(view.getBigInt64(PROPOSAL_OFFSETS.eta, true)).toBe(0x0a0b0c0dn);
    expect(bytes[PROPOSAL_OFFSETS.approvals]).toBe(0b101);
    expect(bytes[PROPOSAL_OFFSETS.status]).toBe(STATUS_EXECUTED);
    expect(bytes[PROPOSAL_OFFSETS.fastTrack]).toBe(1);
    expect(bytes[PROPOSAL_OFFSETS.bump]).toBe(250);
    expect(bytes[PROPOSAL_OFFSETS.action]).toBe(5); // tag của Unlock
  });
});

describe("client trên LiteSVM", () => {
  it("tạo Guard, đường nhanh khi mọi guardian duyệt", async () => {
    const env = await newEnv();
    const { guard, operator, guardians } = await newGuard(env, 2, 1);
    const g = guardOf(env, guard);
    expect(g.operator).toBe(operator.address);
    expect(g.guardianCount).toBe(2);
    const [authority] = await findAuthorityPda({ guard });
    expect(authority).toBeTypeOf("string");

    const { proposal, code } = await propose(env, guard, operator, { __kind: "Noop" });
    expect(code).toBeNull();
    for (const guardian of guardians) {
      expect(await send(env, [getApproveInstruction({ guard, proposal, guardian })])).toBeNull();
    }
    const p = proposalOf(env, proposal);
    expect(approvalCount(p)).toBe(2);
    expect(proposalState(guardOf(env, guard), p, env.svm.getClock().unixTimestamp)).toBe("fast_track_ready");

    expect(await send(env, [getExecuteInstruction({ guard, proposal, authority })])).toBeNull();
    const done = proposalOf(env, proposal);
    expect(done.status).toBe(STATUS_EXECUTED);
    expect(done.fastTrack).toBe(true);
  });

  it("ngưỡng đường nhanh: hiển thị khớp với program, chỉ áp dụng cho nâng cấp", async () => {
    const env = await newEnv();
    const { guard, operator, guardians } = await newGuard(env, 3, 2, 2);
    const g = guardOf(env, guard);
    expect(g.fastTrackThreshold).toBe(2);
    const [authority] = await findAuthorityPda({ guard });
    const { proposal } = await propose(env, guard, operator, { __kind: "Noop" });
    for (const guardian of guardians.slice(0, 2)) {
      expect(await send(env, [getApproveInstruction({ guard, proposal, guardian })])).toBeNull();
    }
    const now = env.svm.getClock().unixTimestamp;
    const p = proposalOf(env, proposal);
    expect(proposalState(g, p, now)).toBe("waiting");
    expect(await send(env, [getExecuteInstruction({ guard, proposal, authority })])).toBe(AUTHORITY_GUARD_ERROR__TOO_EARLY);

    const zero = "11111111111111111111111111111111" as Address;
    const upgrade = { ...p, action: { __kind: "UpgradeProgram" as const, program: zero, buffer: zero, spill: zero } };
    expect(proposalState(g, upgrade, now)).toBe("fast_track_ready");
    expect(proposalState(g, { ...upgrade, approvals: 0b100 }, now)).toBe("waiting");
    expect(proposalState({ ...g, fastTrackThreshold: 0 }, upgrade, now)).toBe("waiting");
    expect(fastTrackVotes({ ...g, guardianCount: 1 }, upgrade.action)).toBeNull();
  });

  it("lockdown làm đề xuất của operator thành stale", async () => {
    const env = await newEnv();
    const { guard, operator, guardians } = await newGuard(env, 2, 1);
    const { proposal } = await propose(env, guard, operator, { __kind: "Noop" });
    expect(await send(env, [getLockdownInstruction({ guard, guardian: guardians[0] })])).toBeNull();
    expect(guardOf(env, guard).mode).toBe(MODE_LOCKDOWN);

    warp(env, 3n * DAY);
    const p = proposalOf(env, proposal);
    expect(proposalState(guardOf(env, guard), p, env.svm.getClock().unixTimestamp)).toBe("stale");
    const [authority] = await findAuthorityPda({ guard });
    expect(await send(env, [getExecuteInstruction({ guard, proposal, authority })])).toBe(
      AUTHORITY_GUARD_ERROR__STALE_PROPOSAL,
    );
  });

  it("adopt_program rồi SetProgramAuthority qua time lock", async () => {
    const env = await newEnv();
    const { guard, operator } = await newGuard(env, 2, 1);
    const [authority] = await findAuthorityPda({ guard });

    // Một program upgradeable dựng tay; quyền nâng cấp đang ở ví `owner`.
    const owner = await generateKeyPairSigner();
    const program = (await generateKeyPairSigner()).address;
    const programdata = await findProgramDataAddress(program);
    installUpgradeable(env, program, programdata, owner.address);

    const adopt = getAdoptProgramInstruction({
      guard,
      program,
      programdata,
      currentAuthority: owner,
      authority,
      loader: LOADER_V3,
    });
    expect(await send(env, [adopt])).toBeNull();
    expect(upgradeAuthority(env, programdata)).toBe(authority);

    const receiver = (await generateKeyPairSigner()).address;
    const action: ActionArgs = { __kind: "SetProgramAuthority", program, newAuthority: receiver };
    const { proposal, code } = await propose(env, guard, operator, action);
    expect(code).toBeNull();
    const execute = withRemainingAccounts(
      getExecuteInstruction({ guard, proposal, authority }),
      await executeRemainingAccounts(action),
    );
    expect(proposalState(guardOf(env, guard), proposalOf(env, proposal), env.svm.getClock().unixTimestamp)).toBe(
      "waiting",
    );
    warp(env, 2n * DAY);
    expect(await send(env, [execute])).toBeNull();
    expect(upgradeAuthority(env, programdata)).toBe(receiver);
  });
});

function installUpgradeable(env: Env, program: Address, programdata: Address, authority: Address) {
  const elf = new Uint8Array(readFileSync(SO)); // ELF hợp lệ bất kỳ: LiteSVM nạp program khi đặt account
  const data = new Uint8Array(45 + elf.length);
  const view = new DataView(data.buffer);
  view.setUint32(0, 3, true); // ProgramData
  data[12] = 1;
  data.set(addressBytes(authority), 13);
  data.set(elf, 45);
  env.svm.setAccount({
    address: programdata,
    data,
    executable: false,
    lamports: lamports(10_000_000_000n),
    programAddress: LOADER_V3,
    space: BigInt(data.length),
  });
  const programAccount = new Uint8Array(36);
  new DataView(programAccount.buffer).setUint32(0, 2, true); // Program
  programAccount.set(addressBytes(programdata), 4);
  env.svm.setAccount({
    address: program,
    data: programAccount,
    executable: true,
    lamports: lamports(10_000_000_000n),
    programAddress: LOADER_V3,
    space: 36n,
  });
}

function addressBytes(address: Address): Uint8Array {
  return new Uint8Array(getAddressEncoder().encode(address));
}

function upgradeAuthority(env: Env, programdata: Address): Address | null {
  const account = env.svm.getAccount(programdata);
  if (!account.exists) throw new Error("không có programdata");
  const data = account.data;
  return data[12] === 1 ? getAddressDecoder().decode(data.slice(13, 45)) : null;
}
