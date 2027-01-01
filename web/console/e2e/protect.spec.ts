// Create Guard và Move authority trên trình duyệt với ví giả Wallet Standard, trên local validator.
import { generateKeyPairSync } from "node:crypto";
import { expect, test } from "@playwright/test";
import {
  appendTransactionMessageInstructions,
  createAddressWithSeed,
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
import { getCreateAccountWithSeedInstruction } from "@solana-program/system";
import { getInitializeMint2Instruction, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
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

test("tạo Guard rồi chuyển mint authority vào, hình Guard đổi theo từng bước", async ({ page }) => {
  test.setTimeout(180_000);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const pkcs8 = [...privateKey.export({ format: "der", type: "pkcs8" })];
  const raw = [...publicKey.export({ format: "der", type: "spki" })].slice(-32);
  const wallet = await createKeyPairSignerFromBytes(new Uint8Array([...pkcs8.slice(-32), ...raw]));
  const guardians = await Promise.all([generateKeyPairSigner(), generateKeyPairSigner(), generateKeyPairSigner()]);
  await airdrop(wallet.address);
  const mint = await createAddressWithSeed({ baseAddress: wallet.address, programAddress: TOKEN_PROGRAM_ADDRESS, seed: "protect" });
  await send(wallet, [
    getCreateAccountWithSeedInstruction({
      payer: wallet,
      newAccount: mint,
      base: wallet.address,
      seed: "protect",
      amount: 1_461_600n,
      space: 82n,
      programAddress: TOKEN_PROGRAM_ADDRESS,
    }),
    getInitializeMint2Instruction({ mint, decimals: 0, mintAuthority: wallet.address }),
  ]);

  await page.addInitScript(fakeWalletScript({ pkcs8, publicKey: raw, address: wallet.address, rpc: RPC, chain: "solana:devnet" }));
  const figure = page.locator(".figure");
  await page.goto("/guard/new/");
  await page.getByRole("button", { name: "E2E Wallet" }).click();
  await page.locator("#guardians").fill(guardians.map((g) => g.address).join("\n"));
  await page.getByLabel("Threshold").fill("2");
  await expect(figure.locator(".fig-guardian")).toHaveCount(3);
  await expect(figure.locator('.fig-guardian[data-on="true"]')).toHaveCount(2);
  await expect(figure).toHaveAttribute("data-draft", "true");
  await page.getByRole("button", { name: "Create Guard" }).click();
  await expect(page.getByRole("heading", { name: "Guard created" })).toBeVisible({ timeout: 60_000 });
  await expect(figure).toHaveAttribute("data-draft", "false");
  const authority = await page.locator("dd code").last().innerText();

  await page.getByRole("link", { name: "Move an authority into this Guard" }).click();
  await page.getByRole("button", { name: "E2E Wallet" }).click();
  await page.getByLabel("Program or mint").fill(mint);
  await page.getByRole("button", { name: "Check", exact: true }).click();
  await expect(figure).toHaveAttribute("data-authority", "outside", { timeout: 30_000 });

  // AC4: sai 4 ký tự thì nút vẫn khoá, và bốn ô không sáng.
  const move = page.getByRole("button", { name: "Move authority" });
  await page.locator("#confirm").fill("0000");
  await expect(move).toBeDisabled();
  await expect(page.locator(".marks")).toHaveAttribute("data-matched", "false");
  await page.locator("#confirm").fill(mint.slice(-4));
  await expect(page.locator(".marks")).toHaveAttribute("data-matched", "true");
  await move.click();
  await expect(page.getByText(/^Protected/)).toBeVisible({ timeout: 60_000 });
  await expect(figure).toHaveAttribute("data-authority", "inside");

  const { value } = await rpc.getAccountInfo(mint, { encoding: "jsonParsed", commitment: "confirmed" }).send();
  expect((value?.data as unknown as { parsed: { info: { mintAuthority: string } } }).parsed.info.mintAuthority).toBe(authority);
});
