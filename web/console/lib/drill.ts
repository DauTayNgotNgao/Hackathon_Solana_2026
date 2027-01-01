/**
 * Diễn tập lockdown trên devnet (C9, AC8 của Console).
 *
 * Kịch bản: ví người dùng làm operator; tài sản là một mint SPL mới (tạo được bằng một giao dịch, không phải deploy
 * program). "Kẻ tấn công" dùng chính khoá operator (coi như đã lộ) đề xuất chuyển quyền mint về ví của hắn. Guardian là
 * tài khoản Vector của khoá Falcon DEMO công khai (lib/drill-key.ts) bật lockdown. Hết time lock, lệnh thực thi của kẻ tấn
 * công chỉ được mô phỏng (không cần ví ký) và phải bị từ chối; chain vẫn cho thấy quyền mint nằm trong Guard.
 *
 * Khoá Falcon demo là ngoại lệ đã được chốt cho trang này: ai cũng sinh lại được, chỉ dùng trên devnet.
 * Console vẫn không nhận hay lưu khoá riêng của người dùng.
 */
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createAddressWithSeed,
  createNoopSigner,
  createTransactionMessage,
  getAddressDecoder,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  some,
  type Address,
  type Blockhash,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";
import { getCreateAccountWithSeedInstruction, getTransferSolInstruction } from "@solana-program/system";
import { getInitializeMint2Instruction, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { falcon512 } from "@noble/post-quantum/falcon.js";
import { sha256, sha512 } from "@noble/hashes/sha2.js";
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { DEFAULT_VALID_SLOTS, execute as vectorExecute, vector } from "@blueshift-gg/vector";
import {
  executeRemainingAccounts,
  findProposalPda,
  getExecuteInstruction,
  getLockdownInstruction,
  getProposeInstruction,
  withRemainingAccounts,
  type ActionArgs,
} from "@quantum-exposure/authority-guard-client";
import { DEMO_IDENTITY_HEX, DEMO_PUBLIC_KEY_SHA256, DEMO_SEED_LABEL, DEMO_VECTOR_ADDRESS } from "./drill-key";
import { buildAdoptMint, buildInitGuard, authorityPdaOf, TokenAuthority } from "./guard";
import { buildUnlockProposal } from "./recover";
import type { CountedRpc } from "./rpc";
import { FALCON_VERIFIER, VECTOR_PROGRAM, buildVectorInitialize, falconVectorKey, fromWeb3, hexToBytes } from "./vector-account";

export { FALCON_VERIFIER, VECTOR_PROGRAM, hexToBytes };

export const DEMO_GUARDIAN = address(DEMO_VECTOR_ADDRESS);
/** Cần bản build `--features devnet` của Guard (time lock tối thiểu 60 giây). */
export const DRILL_OPERATOR_DELAY = 60n;
/** Rent-exempt cho mint 82 byte: (82 + 128) × 6.960 lamport. */
export const MINT_RENT = 1_461_600n;
/** Nạp cho ví tạm của guardian: phí hai giao dịch, rent của Proposal Unlock, và phần còn lại vẫn trên mức rent-exempt. */
export const GUARDIAN_PAYER_LAMPORTS = 5_000_000n;

/** Địa chỉ "ví kẻ tấn công": cố định, không ai giữ khoá (SHA-256 của một nhãn). */
export const ATTACKER = getAddressDecoder().decode(sha256(new TextEncoder().encode("quantum-exposure:drill:attacker")));

/** Operator mới trong diễn tập: địa chỉ mẫu, cố định, không ai giữ khoá. Guard thật phải dùng một khoá mới của mình. */
export const DRILL_NEW_OPERATOR = getAddressDecoder().decode(
  sha256(new TextEncoder().encode("quantum-exposure:drill:new-operator")),
);

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Khoá Falcon demo, sinh lại từ nhãn công khai. Kiểm khoá công khai khớp hằng số, để thư viện đổi là biết ngay. */
export function demoFalconKeys(): { publicKey: Uint8Array; secretKey: Uint8Array } {
  const seed = sha512(new TextEncoder().encode(DEMO_SEED_LABEL)).slice(0, 48);
  const keys = falcon512.keygen(seed);
  if (toHex(sha256(keys.publicKey)) !== DEMO_PUBLIC_KEY_SHA256) {
    throw new Error("The generated demo Falcon key does not match the expected one: the Falcon library changed how it generates keys.");
  }
  return keys;
}

/** Khoá Vector của khoá demo: verifier Falcon-512, identity 1.024 byte, chữ ký nén đệm tới 666 byte. */
export function demoVectorKey() {
  return falconVectorKey(hexToBytes(DEMO_IDENTITY_HEX));
}

/** Lệnh tạo tài khoản Vector demo trên mạng chưa có (giao dịch v1, ví trả phí). */
export function buildDemoVectorInitialize(payer: Address): Instruction[] {
  return buildVectorInitialize(hexToBytes(DEMO_IDENTITY_HEX), payer);
}

export type DrillReadiness = {
  guardProgram: boolean;
  vectorProgram: boolean;
  falconVerifier: boolean;
  demoGuardian: boolean;
};

/** Devnet đã có đủ các program và tài khoản Vector demo chưa (1 credit). */
export async function checkReadiness(rpc: CountedRpc, guardProgram: Address): Promise<DrillReadiness> {
  const { value } = await rpc
    .getMultipleAccounts([guardProgram, VECTOR_PROGRAM, FALCON_VERIFIER, DEMO_GUARDIAN], {
      encoding: "base64",
      dataSlice: { offset: 0, length: 0 },
    })
    .send();
  return {
    guardProgram: value[0]?.executable === true,
    vectorProgram: value[1]?.executable === true,
    falconVerifier: value[2]?.executable === true,
    demoGuardian: value[3]?.owner === VECTOR_PROGRAM,
  };
}

/**
 * Nonce hiện tại của tài khoản Vector demo và hạn của chữ ký (1 credit). Mỗi chữ ký Falcon ký trên nonce này.
 * Vector 2.0 bắt buộc có hạn: lấy slot của chính lần đọc này cộng DEFAULT_VALID_SLOTS (300 slot, khoảng 2 phút).
 */
export async function readDemoNonce(rpc: CountedRpc): Promise<{ nonce: Uint8Array; validUntil: bigint }> {
  const { context, value } = await rpc
    .getMultipleAccounts([DEMO_GUARDIAN], { encoding: "base64", dataSlice: { offset: 0, length: 32 } })
    .send();
  const account = value[0];
  if (!account || account.owner !== VECTOR_PROGRAM) throw new Error("The demo key’s Vector account does not exist on this network yet.");
  return {
    nonce: new Uint8Array(getBase64Encoder().encode(account.data[0])),
    validUntil: BigInt(context.slot) + BigInt(DEFAULT_VALID_SLOTS),
  };
}

export async function drillMintAddress(wallet: Address, guardId: bigint): Promise<Address> {
  return createAddressWithSeed({ baseAddress: wallet, programAddress: TOKEN_PROGRAM_ADDRESS, seed: `qe-drill-${guardId}` });
}

/**
 * Bước 1: tạo mint mới (ví là mint authority), tạo Guard (guardian = khoá demo), chuyển mint authority vào Guard, và nạp
 * phí cho ví tạm gửi giao dịch của guardian.
 */
export async function buildDrillSetup(wallet: TransactionSigner, guardId: bigint, guardianPayer: Address) {
  const mint = await drillMintAddress(wallet.address, guardId);
  const { guard, authority, instruction: initGuard } = await buildInitGuard(wallet, guardId, {
    operator: wallet.address,
    guardians: [DEMO_GUARDIAN],
    threshold: 1,
    operatorDelay: DRILL_OPERATOR_DELAY,
    guardianDelay: 0n,
    fastTrackThreshold: 0,
  });
  const instructions: Instruction[] = [
    getCreateAccountWithSeedInstruction({
      payer: wallet,
      newAccount: mint,
      base: wallet.address,
      seed: `qe-drill-${guardId}`,
      amount: MINT_RENT,
      space: 82n,
      programAddress: TOKEN_PROGRAM_ADDRESS,
    }),
    getInitializeMint2Instruction({ mint, decimals: 0, mintAuthority: wallet.address }),
    initGuard,
    await buildAdoptMint(guard, mint, TOKEN_PROGRAM_ADDRESS, wallet, TokenAuthority.MintTokens),
    getTransferSolInstruction({ source: wallet, destination: guardianPayer, amount: GUARDIAN_PAYER_LAMPORTS }),
  ];
  return { guard, authority, mint, instructions };
}

export function attackAction(mint: Address): ActionArgs {
  return { __kind: "SetTokenAuthority", mint, authorityType: TokenAuthority.MintTokens, newAuthority: some(ATTACKER) };
}

/** Bước 2: khoá operator đã lộ đề xuất chuyển mint authority về ví kẻ tấn công. */
export async function buildAttackProposal(guard: Address, proposalIndex: bigint, operator: TransactionSigner, mint: Address) {
  const proposal = await findProposalPda(guard, proposalIndex);
  const instruction = getProposeInstruction({ guard, proposal, proposer: operator, payer: operator, action: attackAction(mint) });
  return { proposal, instruction };
}

function toWeb3(ix: Instruction): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(ix.programAddress),
    keys: (ix.accounts ?? []).map((a) => ({
      pubkey: new PublicKey(a.address),
      isSigner: a.role === AccountRole.READONLY_SIGNER || a.role === AccountRole.WRITABLE_SIGNER,
      isWritable: a.role === AccountRole.WRITABLE || a.role === AccountRole.WRITABLE_SIGNER,
    })),
    data: new Uint8Array(ix.data ?? []),
  });
}

/**
 * Guardian Falcon demo chạy `inner` qua Vector (Verify → Advance → Passthrough). Ký Falcon ngay trong trình duyệt bằng
 * khoá demo. `feePayer` là ví tạm: chữ ký phủ cả giao dịch, nên không được để ví nào thêm lệnh sau khi ký.
 */
async function signAsDemoGuardian(
  inner: Instruction,
  nonce: Uint8Array,
  feePayer: Address,
  validUntil: bigint,
): Promise<Instruction[]> {
  const { secretKey } = demoFalconKeys();
  const account = vector(demoVectorKey());
  if (account.address.toBase58() !== DEMO_GUARDIAN) throw new Error("The demo key’s Vector address does not match.");
  const { instructions } = await vectorExecute({
    signers: [{ ...account.at(nonce), sign: (message) => falcon512.sign(message, secretKey) }],
    feePayer: new PublicKey(feePayer),
    instructions: [toWeb3(inner)],
    validUntil,
  });
  return instructions.map(fromWeb3);
}

/** Bước 3: guardian Falcon bật lockdown. */
export async function buildGuardianLockdown(
  guard: Address,
  nonce: Uint8Array,
  feePayer: Address,
  validUntil: bigint,
): Promise<Instruction[]> {
  const lockdown = getLockdownInstruction({ guard, guardian: createNoopSigner(DEMO_GUARDIAN) });
  return signAsDemoGuardian(lockdown, nonce, feePayer, validUntil);
}

/** Bước 6: guardian Falcon đề xuất Unlock kèm operator mới; `feePayer` trả phí và rent của Proposal. */
export async function buildGuardianUnlock(
  guard: Address,
  proposalIndex: bigint,
  newOperator: Address,
  nonce: Uint8Array,
  feePayer: Address,
  validUntil: bigint,
): Promise<Instruction[]> {
  const propose = await buildUnlockProposal(
    guard,
    proposalIndex,
    createNoopSigner(DEMO_GUARDIAN),
    createNoopSigner(feePayer),
    newOperator,
  );
  return signAsDemoGuardian(propose, nonce, feePayer, validUntil);
}

/** Bước 4: lệnh thực thi của kẻ tấn công (chỉ mô phỏng). */
export async function buildAttackExecute(guard: Address, proposalIndex: bigint, mint: Address): Promise<Instruction> {
  const proposal = await findProposalPda(guard, proposalIndex);
  const authority = await authorityPdaOf(guard);
  const ix = getExecuteInstruction({ guard, proposal, authority });
  return withRemainingAccounts(ix, await executeRemainingAccounts(attackAction(mint), { tokenProgram: TOKEN_PROGRAM_ADDRESS }));
}

export type Simulation = { ok: true; logs: string[] } | { ok: false; code: number | null; logs: string[] };

/** Mô phỏng không cần chữ ký (sigVerify = false, thay blockhash). 1 credit. */
export async function simulate(rpc: CountedRpc, feePayer: Address, instructions: Instruction[]): Promise<Simulation> {
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(feePayer, m),
    (m) =>
      setTransactionMessageLifetimeUsingBlockhash(
        { blockhash: "11111111111111111111111111111111" as Blockhash, lastValidBlockHeight: 0n },
        m,
      ),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  const wire = getBase64EncodedWireTransaction(compileTransaction(message));
  const { value } = await rpc
    .simulateTransaction(wire, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true })
    .send();
  const logs = [...(value.logs ?? [])];
  if (!value.err) return { ok: true, logs };
  return { ok: false, code: customErrorCode(value.err), logs };
}

export function customErrorCode(err: unknown): number | null {
  const ie = (err as { InstructionError?: [number, unknown] })?.InstructionError;
  const detail = ie?.[1] as { Custom?: number | bigint } | undefined;
  return detail?.Custom === undefined ? null : Number(detail.Custom);
}

export const GUARD_ERRORS: Record<number, string> = {
  6000: "the proposer is not the Guard’s operator",
  6003: "the Guard is in lockdown",
  6006: "the proposal is no longer valid (the Guard changed mode after it was made)",
  6007: "the time lock is not over",
};
