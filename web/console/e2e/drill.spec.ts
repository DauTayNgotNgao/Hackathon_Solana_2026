// C10, C11: E2E diễn tập trên local validator (Guard build devnet, Vector, verifier Falcon thật), ví giả Wallet Standard.
// Cần validator đang chạy (e2e/start-validator.sh) và trang build với NEXT_PUBLIC_ACTION_RPC trỏ vào nó (npm run e2e).
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { getAddressDecoder } from "@solana/kit";
import { fakeWalletScript } from "./fake-wallet";

const RPC = process.env.E2E_RPC || "http://127.0.0.1:8899";

async function rpc(method: string, params: unknown[]) {
  const res = await fetch(RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }).then((r) => r.json());
  if (res.error) throw new Error(`${method}: ${res.error.message}`);
  return res.result;
}

test("diễn tập: kẻ tấn công bị chặn sau lockdown, rồi Guard phục hồi với operator mới", async ({ page }) => {
  test.setTimeout(240_000);
  let pkcs8: number[], raw: number[];
  if (process.env.E2E_WALLET_FILE) {
    // Chạy trên devnet thật: faucet hay chặn, nên dùng ví test đã nạp sẵn (file nằm ngoài repo, không commit).
    ({ pkcs8, publicKey: raw } = JSON.parse(readFileSync(process.env.E2E_WALLET_FILE, "utf8")));
  } else {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    pkcs8 = [...privateKey.export({ format: "der", type: "pkcs8" })];
    raw = [...publicKey.export({ format: "der", type: "spki" })].slice(-32);
  }
  const address = getAddressDecoder().decode(new Uint8Array(raw));
  if (!process.env.E2E_WALLET_FILE) await rpc("requestAirdrop", [address, 5_000_000_000, { commitment: "confirmed" }]);
  await expect.poll(async () => (await rpc("getBalance", [address, { commitment: "confirmed" }])).value, { timeout: 30_000 }).toBeGreaterThan(0);

  await page.addInitScript(fakeWalletScript({ pkcs8, publicKey: raw, address, rpc: RPC, chain: "solana:devnet" }));
  await page.goto("/drill/");
  // E2E_SHOTS=<thư mục>: chụp từng cảnh, dùng cho deck và để soát giao diện.
  const shot = async (name: string) => {
    if (!process.env.E2E_SHOTS) return;
    await page.waitForTimeout(500); // đợi đổi màu xong
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` });
  };

  // Devnet mới chưa có tài khoản Vector demo: tạo bằng nút của trang, giao dịch v1 (C11).
  // Trên devnet thật, tài khoản có thể đã được tạo ở lần chạy trước.
  const demoAccount = page.getByText(/[✓✗] Vector account for the demo key/);
  await expect(demoAccount).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "E2E Wallet" }).click();
  if ((await demoAccount.textContent())?.startsWith("✗")) {
    await page.getByRole("button", { name: /Create the demo Vector account/ }).click();
  }
  await expect(page.getByText("✓ Vector account for the demo key")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("✗")).toHaveCount(0);

  // Cảnh 3D dựng được (không rơi về bản chỉ có chữ).
  await expect(page.locator(".vault canvas")).toBeVisible();
  await expect(page.locator(".vault-labels span").first()).toHaveCSS("opacity", "1", { timeout: 15_000 });

  await page.getByRole("button", { name: "Set up" }).click();
  await expect(page.getByText(/^Guard .* · Mint /)).toBeVisible({ timeout: 60_000 });
  await shot("1-guard");

  await page.getByRole("button", { name: "Send the attacker’s proposal" }).click();
  await expect(page.getByText(/\d+ s left on the time lock/)).toBeVisible({ timeout: 60_000 });
  await shot("2-tan-cong");

  await page.getByRole("button", { name: "Trigger lockdown" }).click();
  await expect(page.getByText("The Guard is in lockdown.")).toBeVisible({ timeout: 60_000 });
  await shot("3-lockdown");

  await expect(page.getByText("The time lock is over.")).toBeVisible({ timeout: 90_000 });
  await page.getByRole("button", { name: "Try to execute" }).click();
  await expect(page.getByText(/^Rejected: the proposal is no longer valid/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("The attack got through")).toHaveCount(0);
  await shot("4-bi-tu-choi");

  await page.getByRole("button", { name: "Check the mint authority" }).click();
  await expect(page.getByText(/^The Guard held/)).toBeVisible({ timeout: 30_000 });
  await shot("5-doc-lai");

  // C12: phục hồi.
  await page.getByRole("button", { name: "Propose unlock" }).click();
  await expect(page.getByRole("button", { name: "Execute unlock" })).toBeEnabled({ timeout: 60_000 });
  await page.getByRole("button", { name: "Execute unlock" }).click();
  await expect(page.getByText("The Guard is back to normal with its new operator.")).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Try the old key" }).click();
  await expect(page.getByText(/^Recovery complete/)).toBeVisible({ timeout: 30_000 });
  await shot("6-phuc-hoi");
});
