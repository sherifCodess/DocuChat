import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
test.use({
  viewport: { width: 375, height: 812 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 2,
});
test("mobile preview startup, drawers and denial", async ({ page }) => {
  await page.addInitScript(() => {
    const measures = { lcp: 0, cls: 0, longestEvent: 0 };
    Object.assign(window, { measures });
    for (const type of ["largest-contentful-paint", "layout-shift", "event"]) {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          const entry = e as PerformanceEntry & {
            hadRecentInput?: boolean;
            value?: number;
          };
          if (type === "largest-contentful-paint")
            measures.lcp = Math.round(e.startTime);
          if (type === "layout-shift" && !entry.hadRecentInput)
            measures.cls += entry.value ?? 0;
          if (type === "event")
            measures.longestEvent = Math.max(measures.longestEvent, e.duration);
        }
      }).observe({ type, buffered: true });
    }
  });
  await page.goto("/admin");
  const tap = (name: string) =>
    page.getByRole("button", { name, exact: true }).tap();
  await tap("Create account");
  const email = "touch-" + randomUUID().slice(0, 8) + "@example.invalid",
    password = randomUUID() + "A1";
  await page.locator("input[name=email]").fill(email);
  await page.locator("input[name=password]").fill(password);
  await tap("Create account");
  await expect(page.getByRole("status")).toContainText("Account created");
  await page.locator("input[name=password]").fill(password);
  await tap("Sign in");
  await page.getByRole("checkbox").check();
  await tap("Enter workspace");
  await expect(
    page.getByRole("heading", { name: "What would you like to explore?" }),
  ).toBeVisible();
  await tap("Toggle navigation");
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByText("Welcome to DocuChat")).toBeVisible();
  await expect(page.getByText("Role management")).toHaveCount(0);
  await tap("Dark mode");
  await tap("Close");
  await tap("Toggle documents");
  await expect(page.getByText("Your library is empty")).toBeVisible();
  await tap("Add document");
  await page.locator("input[type=file]").setInputFiles({
    name: "unsupported.exe",
    mimeType: "application/octet-stream",
    buffer: Buffer.from("Synthetic"),
  });
  await expect(page.getByRole("alert")).toContainText("Select a PDF");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("dialog", { name: "Document library" }),
  ).toBeVisible();
  await tap("Close");
  mkdirSync("../.runtime/b41-evidence", { recursive: true });
  await page.screenshot({ path: "../.runtime/b41-evidence/mobile-dark.png" });
  console.log(
    "mobile lab",
    await page.evaluate(() => Reflect.get(window, "measures")),
  );
  const results = await Promise.all(
    Array.from({ length: 8 }, async () => {
      const start = Date.now();
      const response = await page.request.get(
        "http://127.0.0.1:3000/health/ready",
      );
      expect(response.status()).toBe(200);
      return Date.now() - start;
    }),
  );
  console.log(
    "8 concurrent readiness checks ms",
    results.sort((a, b) => a - b),
  );
  await tap("Toggle navigation");
  await tap("Sign out");
  await expect(page.getByText("Welcome back")).toBeVisible();
});
