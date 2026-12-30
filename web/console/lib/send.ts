/**
 * Gửi giao dịch bằng ví (Wallet Standard). Ví tự ký và gửi; Console chỉ lấy blockhash và theo dõi xác nhận qua
 * RPC có đếm credit. Console không bao giờ thấy khoá riêng (web/console/CLAUDE.md).
 */
import {
  appendTransactionMessageInstructions,
  createTransactionMessage,
  estimateResourceLimitsFactory,
  fillTransactionMessageProvisoryResourceLimits,
  getBase58Decoder,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageConfig,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signAndSendTransactionMessageWithSigners,
  signTransactionMessageWithSigners,
  type Blockhash,
  type Instruction,
  type KeyPairSigner,
  type Signature,
  type TransactionSendingSigner,
  type TransactionSigner,
} from "@solana/kit";
import type { CountedRpc } from "./rpc";

/** Phiên bản giao dịch: 0 cho mọi giao dịch vừa 1.232 byte; 1 (SIMD-0385, tối đa 4.096 byte) chỉ khi cần và ví hỗ trợ. */
export type TxVersion = 0 | 1;

/**
 * Ví có ký và gửi được giao dịch v1 không: đọc `supportedTransactionVersions` của feature
 * `solana:signAndSendTransaction` (Console chỉ dùng đường này). Thiếu thông tin thì coi như không.
 */
export function walletSupportsV1(signAndSendFeature: unknown): boolean {
  const versions = (signAndSendFeature as { supportedTransactionVersions?: readonly unknown[] } | null)?.supportedTransactionVersions;
  return Array.isArray(versions) && versions.includes(1);
}

const PAGE = 32 * 1024;

/** Hạn mức cho giao dịch v1 từ số đo mô phỏng: CU cộng 10%, data size làm tròn lên bội 32 KiB (plan mục 4d). */
export function v1Limits(measured: { computeUnitLimit: number; loadedAccountsDataSizeLimit: number }) {
  return {
    computeUnitLimit: Math.min(1_400_000, Math.ceil(measured.computeUnitLimit * 1.1)),
    loadedAccountsDataSizeLimit: Math.ceil(measured.loadedAccountsDataSizeLimit / PAGE) * PAGE,
  };
}

/** Tin nhắn giao dịch v1, chưa có hạn mức (để giữ chỗ cho bước ước lượng). Không có lệnh ComputeBudget. */
export function v1Message(feePayer: TransactionSigner, blockhash: { blockhash: Blockhash; lastValidBlockHeight: bigint }, instructions: Instruction[]) {
  return pipe(
    createTransactionMessage({ version: 1 }),
    (m) => setTransactionMessageFeePayerSigner(feePayer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
    (m) => fillTransactionMessageProvisoryResourceLimits(m),
  );
}

export async function sendWithWallet(
  rpc: CountedRpc,
  feePayer: TransactionSendingSigner,
  instructions: Instruction[],
  version: TxVersion = 0,
): Promise<Signature> {
  const { value: blockhash } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  if (version === 1) {
    const draft = v1Message(feePayer, blockhash, instructions);
    // Một lần mô phỏng (1 credit): v1 không có hạn mức mặc định, để trống là 0 CU và 0 byte.
    const measured = await estimateResourceLimitsFactory({ rpc })(draft);
    const message = setTransactionMessageConfig(v1Limits(measured), draft);
    const bytes = await signAndSendTransactionMessageWithSigners(message);
    return getBase58Decoder().decode(bytes) as Signature;
  }
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(feePayer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  const bytes = await signAndSendTransactionMessageWithSigners(message);
  return getBase58Decoder().decode(bytes) as Signature;
}

/**
 * Gửi bằng ví tạm sinh trong trang (chỉ trang diễn tập). Chữ ký Falcon của guardian phủ cả giao dịch, mà ví như Phantom
 * tự thêm lệnh ComputeBudget trước khi ký, nên giao dịch của guardian không đi qua ví người dùng được.
 */
export async function sendWithTemporaryPayer(rpc: CountedRpc, payer: KeyPairSigner, instructions: Instruction[]): Promise<Signature> {
  const { value: blockhash } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const signed = await signTransactionMessageWithSigners(
    pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayerSigner(payer, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
      (m) => appendTransactionMessageInstructions(instructions, m),
    ),
  );
  await rpc
    .sendTransaction(getBase64EncodedWireTransaction(signed), { encoding: "base64", preflightCommitment: "confirmed" })
    .send();
  return getSignatureFromTransaction(signed);
}

/** Chờ giao dịch được xác nhận: tối đa `tries` lần, mỗi lần 1 credit. */
export async function waitForConfirmation(
  rpc: CountedRpc,
  signature: Signature,
  tries = 20,
  delayMs = 1_500,
): Promise<"confirmed" | "failed" | "timeout"> {
  for (let i = 0; i < tries; i++) {
    const { value } = await rpc.getSignatureStatuses([signature]).send();
    const status = value[0];
    if (status?.err) return "failed";
    if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") return "confirmed";
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  return "timeout";
}
