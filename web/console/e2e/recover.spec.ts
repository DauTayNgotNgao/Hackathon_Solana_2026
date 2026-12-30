// C12: trang /recover/ với guardian ký bằng ví (ví giả Wallet Standard), trên local validator.
// Guard dựng sẵn bằng script: ví của trang là guardian 0, guardian 1 do test giữ, ngưỡng 2.
import { generateKeyPairSync } from "node:crypto";
import { expect, test } from "@playwright/test";
import {
  appendTransactionMessageInstructions,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createTransactionMessage,
  generateKeyPairSigner,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
import { findProposalPda } from "@quantum-exposure/authority-guard-client";
import { buildInitGuard } from "../lib/guard";
import { loadGuard } from "../lib/protect";
import { buildApprove } from "../lib/recover";
import type { CountedRpc } from "../lib/rpc";
import { fakeWalletScript } from "./fake-wallet";

const RPC = process.env.E2E_RPC || "http://127.0.0.1:8899";
const rpc = createSolanaRpc(RPC);

// Cần airdrop, nên chỉ chạy trên local validator.
test.skip(!/127\.0\.0\.1|localhost/.test(RPC), "chỉ chạy trên local validator");

async function airdrop(to: Address) {
  await (rpc as unknown as { requestAirdrop: (a: Address, l: bigint, c: object) => { send(): Promise<unknown> } })
    .requestAirdrop(to, 5_000_000_000n, { commitment: "confirmed" })
    .send();
  await expect.poll(async () => (await rpc.getBalance(to, { commitment: "confirmed" }).send()).value, { timeout: 30_000 }).toBeGreaterThan(0n);
}

async function send(payer: KeyPairSigner, instructions: Instruction[]) {
  const { value: blockhash } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const tx = await signTransactionMessageWithSigners(
    pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayerSigner(payer, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
      (m) => appendTransactionMessageInstructions(instructions, m),
    ),
  );
  await rpc.sendTransaction(getBase64EncodedWireTransaction(tx), { encoding: "base64", preflightCommitment: "confirmed" }).send();
  const signature = getSignatureFromTransaction(tx);
  await expect
    .poll(async () => (await rpc.getSignatureStatuses([signature]).send()).value[0]?.confirmationStatus ?? null, { timeout: 30_000 })
    .toMatch(/confirmed|finalized/);
}

test("phục hồi: guardian lockdown, đề xuất Unlock, guardian thứ hai duyệt, thực thi", async ({ page }) => {
  test.setTimeout(180_000);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const pkcs8 = [...privateKey.export({ format: "der", type: "pkcs8" })];
  const raw = [...publicKey.export({ format: "der", type: "spki" })].slice(-32);
  const wallet = await createKeyPairSignerFromBytes(new Uint8Array([...pkcs8.slice(-32), ...raw]));
  const [second, operator, fresh] = await Promise.all([generateKeyPairSigner(), generateKeyPairSigner(), generateKeyPairSigner()]);
  await Promise.all([airdrop(wallet.address), airdrop(second.address)]);
  const { guard, instruction } = await buildInitGuard(second, 0n, {
    operator: operator.address,
    guardians: [wallet.address, second.address],
    threshold: 2,
    operatorDelay: 60n,
    guardianDelay: 0n, fastTrackThreshold: 0,
  });
  await send(second, [instruction]);

  await page.addInitScript(fakeWalletScript({ pkcs8, publicKey: raw, address: wallet.address, rpc: RPC, chain: "solana:devnet" }));
  await page.goto(`/recover/?guard=${guard}`);
  await page.getByRole("button", { name: "E2E Wallet" }).click();
  await page.getByRole("button", { name: "Open Guard" }).click();
  await page.getByRole("button", { name: "Trigger lockdown" }).click();
  await expect(page.getByText("The Guard is in lockdown")).toBeVisible({ timeout: 60_000 });

  // Operator cũ bị từ chối; sai 4 ký tự thì nút vẫn khoá (AC9).
  const propose = page.getByRole("button", { name: "Create unlock proposal" });
  await page.getByLabel("New operator", { exact: true }).fill(operator.address);
  await expect(page.getByText(/This is the current operator/)).toBeVisible();
  await expect(propose).toBeDisabled();
  await page.getByLabel("New operator", { exact: true }).fill(fresh.address);
  await page.locator("#confirm").fill("0000"); // số 0 không có trong base58
  await expect(propose).toBeDisabled();
  await page.locator("#confirm").fill(fresh.address.slice(-4));
  await propose.click();
  await expect(page.getByText(/1\/2 votes/)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("button", { name: "Execute unlock" })).toHaveCount(0);

  await send(second, [buildApprove(guard, await findProposalPda(guard, 0n), second)]);
  await page.getByRole("button", { name: "Refresh" }).click();
  await page.getByRole("button", { name: "Execute unlock" }).click();
  await expect(page.getByText(/^Recovered/)).toBeVisible({ timeout: 60_000 });

  const after = await loadGuard(rpc as unknown as CountedRpc, guard);
  expect(after?.operator).toBe(fresh.address);
  expect(after?.mode).toBe(0);
});
