/**
 * Gửi giao dịch bằng ví (Wallet Standard). Ví tự ký và gửi; Console chỉ lấy blockhash và theo dõi xác nhận qua
 * RPC có đếm credit. Console không bao giờ thấy khoá riêng (web/console/CLAUDE.md).
 */
import {
  appendTransactionMessageInstructions,
  createTransactionMessage,
  getBase58Decoder,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signAndSendTransactionMessageWithSigners,
  type Instruction,
  type Signature,
  type TransactionSendingSigner,
} from "@solana/kit";
import type { CountedRpc } from "./rpc";

export async function sendWithWallet(
  rpc: CountedRpc,
  feePayer: TransactionSendingSigner,
  instructions: Instruction[],
): Promise<Signature> {
  const { value: blockhash } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(feePayer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  const bytes = await signAndSendTransactionMessageWithSigners(message);
  return getBase58Decoder().decode(bytes) as Signature;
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
