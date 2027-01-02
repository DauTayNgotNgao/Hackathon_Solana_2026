// C15: trang giới thiệu. Không cần validator.
import { expect, test } from "@playwright/test";

test("trang giới thiệu: bản ghi có giao dịch cho từng bước, link nội bộ đều mở được", async ({ page, request }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Lose a key. Keep your program.");

  const seen = new Set<string>();
  for (const tab of ["Protect", "Attack", "Lockdown", "New key", "Recover"]) {
    const button = page.getByRole("button", { name: tab, exact: true });
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    const href = await page.getByRole("link", { name: "View transaction" }).getAttribute("href");
    expect(href).toMatch(/^https:\/\/explorer\.solana\.com\/tx\/[1-9A-HJ-NP-Za-km-z]{87,88}\?cluster=devnet$/);
    seen.add(href!);
  }
  expect(seen.size).toBe(5);

  const hrefs = await page.locator("a[href]").evaluateAll((links) => links.map((a) => a.getAttribute("href")!));
  for (const href of new Set(hrefs.filter((h) => h.startsWith("/")))) expect((await request.get(href)).status(), href).toBe(200);
  for (const href of new Set(hrefs.filter((h) => h.startsWith("#")))) await expect(page.locator(href)).toHaveCount(1);

  await page.getByRole("link", { name: "Start the drill" }).click();
  await expect(page).toHaveURL(/\/drill\/$/);
  await expect(page.getByRole("banner").getByText("Shorline Console")).toBeVisible();
});

test("trang giới thiệu không tràn ngang trên điện thoại", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
});

test("trang giới thiệu: phát bản ghi tự chuyển bước, và dừng được hình động", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Play recording" }).click();
  await expect(page.getByRole("button", { name: "Protect", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Attack", exact: true })).toHaveAttribute("aria-pressed", "true", { timeout: 6_000 });
  await page.getByRole("button", { name: "Stop", exact: true }).click();

  const frame = () => page.locator("canvas").evaluate((c) => (c as HTMLCanvasElement).toDataURL());
  await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
  const moving = await frame();
  await expect.poll(frame).not.toBe(moving);
  await page.getByRole("button", { name: "Pause animation" }).click();
  await page.waitForTimeout(200);
  const paused = await frame();
  await page.waitForTimeout(500);
  expect(await frame()).toBe(paused);
});

test("không có ví, trên điện thoại: trang diễn tập dẫn tới bản ghi, và trang giới thiệu nói ai nâng cấp được Guard", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/drill/");
  await page.getByRole("link", { name: "Watch the 93-second recording" }).click();
  await expect(page).toHaveURL(/\/#recording$/);
  await expect(page.getByRole("button", { name: "Play recording" })).toBeInViewport();
  await expect(page.locator("#limits")).toContainText("single team wallet");
});
