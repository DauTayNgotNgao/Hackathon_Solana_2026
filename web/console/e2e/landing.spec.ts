// C15: trang giới thiệu. Không cần validator.
import { expect, test } from "@playwright/test";

test("trang giới thiệu: bản ghi có giao dịch cho từng bước, link nội bộ đều mở được", async ({ page, request }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Lộ khoá, không mất program.");

  const seen = new Set<string>();
  for (const tab of ["Bảo vệ", "Tấn công", "Lockdown", "Đổi khoá", "Phục hồi"]) {
    const button = page.getByRole("button", { name: tab, exact: true });
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    const href = await page.getByRole("link", { name: "Xem giao dịch trên explorer" }).getAttribute("href");
    expect(href).toMatch(/^https:\/\/explorer\.solana\.com\/tx\/[1-9A-HJ-NP-Za-km-z]{87,88}\?cluster=devnet$/);
    seen.add(href!);
  }
  expect(seen.size).toBe(5);

  const hrefs = await page.locator("a[href]").evaluateAll((links) => links.map((a) => a.getAttribute("href")!));
  for (const href of new Set(hrefs.filter((h) => h.startsWith("/")))) expect((await request.get(href)).status(), href).toBe(200);
  for (const href of new Set(hrefs.filter((h) => h.startsWith("#")))) await expect(page.locator(href)).toHaveCount(1);

  await page.getByRole("link", { name: "Bắt đầu diễn tập" }).click();
  await expect(page).toHaveURL(/\/drill\/$/);
  await expect(page.getByRole("banner").getByText("Migration Console")).toBeVisible();
});

test("trang giới thiệu không tràn ngang trên điện thoại", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
});
