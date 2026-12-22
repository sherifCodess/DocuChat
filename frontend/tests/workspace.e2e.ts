import { test, expect, type Page } from "@playwright/test";
import { AxeBuilder } from "@axe-core/playwright";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const click = (page: Page, name: string) => button(page, name).click();
const report = "../.runtime/b41-evidence";
async function signIn(page: Page, email: string, password: string) {
  await page.locator("input[name=email]").fill(email);
  await page.locator("input[name=password]").fill(password);
  await click(page, "Sign in");
  await page.getByRole("checkbox").check();
  await click(page, "Enter workspace");
  await expect(
    page.getByRole("heading", { name: "What would you like to explore?" }),
  ).toBeVisible();
}
async function shot(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: report + "/" + name + ".png" });
}
async function startDocumentChat(page: Page, title: string) {
  const locationKey = await page.evaluate(() => history.state?.key);
  await click(page, "Start document chat");
  await expect(page.getByTitle("Clear document")).toContainText(title);
  return locationKey;
}
async function submitForReview(page: Page, question: string) {
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await input.fill(question);
  await expect(button(page, "Send message")).toBeEnabled();
  const posted = page.waitForResponse(
    (r) => r.url().endsWith("/messages") && r.request().method() === "POST",
  );
  await input.press("Enter");
  const response = await posted;
  expect(response.status()).toBe(201);
  const { assistantMessage } = (await response.json()).data;
  expect(assistantMessage.metadata.reviewStatus).toBe("PENDING");
  expect(assistantMessage.metadata.citations).toEqual([]);
  await expect(
    page.getByRole("status").filter({ hasText: "Awaiting human review" }),
  ).toBeVisible();
}
async function scan(page: Page, view: string) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  console.log(
    view,
    "axe",
    violations.map((v) => [v.id, v.nodes.map((n) => n.target).join(",")]),
  );
  expect.soft(violations.map((v) => v.id)).toEqual([]);
}
test("synthetic research, private review and account separation", async ({
  page,
}) => {
  mkdirSync(report, { recursive: true });
  const email = "demo-" + randomUUID().slice(0, 8) + "@example.invalid",
    password = randomUUID() + "A1";
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.name));
  await page.addInitScript(() => {
    const samples = {
      lcp: 0,
      cls: 0,
      event: 0,
      type: "",
      target: "",
      delay: 0,
      processing: 0,
    };
    Object.assign(window, { samples });
    for (const type of ["largest-contentful-paint", "layout-shift", "event"]) {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          const entry = e as PerformanceEntry & {
            hadRecentInput?: boolean;
            value?: number;
          };
          if (type === "largest-contentful-paint")
            samples.lcp = Math.round(e.startTime);
          if (type === "layout-shift" && !entry.hadRecentInput)
            samples.cls += entry.value ?? 0;
          if (type === "event" && e.duration > samples.event) {
            const detail = e as PerformanceEventTiming;
            samples.event = e.duration;
            samples.type = e.name;
            samples.target =
              detail.target instanceof Element ? detail.target.tagName : "";
            samples.delay = Math.round(detail.processingStart - e.startTime);
            samples.processing = Math.round(
              detail.processingEnd - detail.processingStart,
            );
          }
        }
      }).observe({ type, buffered: true });
    }
  });
  await page.goto("/reviews");
  await expect(page.getByText("Welcome back")).toBeVisible();
  await shot(page, "login");
  await page.keyboard.press("Tab");
  await expect(page.locator("input[name=email]")).toBeFocused();
  await click(page, "Create account");
  await page.locator("input[name=email]").fill(email);
  await page.locator("input[name=password]").fill(password);
  const registration = page.waitForResponse(
    (r) =>
      r.url().endsWith("/auth/register") && r.request().method() === "POST",
  );
  await click(page, "Create account");
  const member = (await (await registration).json()).data.id;
  await expect(page.getByText(/Account created/)).toBeVisible();
  await signIn(page, email, password);
  await expect(button(page, "Reviews")).toHaveCount(0);
  await expect(button(page, "Role management")).toHaveCount(0);
  await expect(page.getByText("Your library is empty")).toBeVisible();
  await shot(page, "desktop-light");
  await scan(page, "light");
  await click(page, "Add document");
  await expect(button(page, "Close")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(button(page, "Add document")).toBeFocused();
  await click(page, "Add document");
  await page.locator("input[type=file]").setInputFiles({
    name: "Prism.txt",
    mimeType: "text/plain",
    buffer: Buffer.from(
      "Prism Station stores 17 turquoise lanterns in the western tower.",
    ),
  });
  await page.getByRole("checkbox").check();
  const start = Date.now();
  const uploadResult = page.waitForResponse(
    (r) => r.url().endsWith("/documents/upload") && r.status() === 202,
  );
  await click(page, "Add to library");
  const documentId = (await (await uploadResult).json()).data.document.id;
  await expect(
    page.locator("[role=status]").filter({ hasText: "Indexed" }),
  ).toBeVisible({ timeout: 30000 });
  console.log("upload to observed ready ms", Date.now() - start);
  await expect(button(page, "Delete document")).toHaveCount(0);
  const locationKey = await startDocumentChat(page, "Prism.txt");
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await composer.fill("How many lanterns are stored at Prism Station?");
  await composer.press("Shift+Enter");
  await expect(composer).toHaveValue(
    "How many lanterns are stored at Prism Station?\n",
  );
  expect(await page.evaluate(() => history.state?.key)).toBe(locationKey);
  await expect(button(page, "Send message")).toBeEnabled();
  const posted = page.waitForResponse(
    (r) => r.url().endsWith("/messages") && r.request().method() === "POST",
  );
  await composer.press("Enter");
  expect((await posted).status()).toBe(201);
  await expect(
    page.getByText("17 turquoise lanterns", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: /Source 1/ }).click();
  await expect(page.getByText("Source 1", { exact: true })).toBeVisible();
  await shot(page, "grounded");
  await click(page, "Dark mode");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(button(page, "Light mode")).toHaveCSS(
    "color",
    await page.locator("body").evaluate((el) => getComputedStyle(el).color),
  );
  await scan(page, "dark");
  await shot(page, "desktop-dark");
  for (const width of [1280, 1024, 768, 375, 320]) {
    await page.setViewportSize({ width, height: 812 });
    await expect(composer).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            document.documentElement.scrollWidth <= innerWidth &&
            [...document.querySelectorAll(".compose,.center,.stream")].every(
              (n) => n.scrollWidth <= n.clientWidth + 1,
            ),
        ),
      )
      .toBe(true);
    if (width === 375 || width === 768) {
      await shot(page, "width-" + width);
      await click(page, "Toggle documents");
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.keyboard.press("Escape");
    }
  }
  await click(page, "Toggle navigation");
  await click(page, "Light mode");
  await page.keyboard.press("Escape");
  await shot(page, "mobile-light");
  await scan(page, "mobile light");
  await page.setViewportSize({ width: 1440, height: 900 });
  await submitForReview(page, "Is the count uncertain?");
  await click(page, "Research");
  await page.getByLabel("Research question").fill("How many lanterns?");
  await click(page, "Run research");
  await expect(page.getByText("The station stores 17 lanterns.")).toBeVisible();
  await click(page, "Memory");
  await expect(page.getByText("Prefers short research notes.")).toBeVisible();
  await click(page, "Delete memory");
  await click(page, "Delete");
  await expect(page.getByText("Memory deleted.")).toBeVisible();
  console.log(
    "desktop lab",
    await page.evaluate(() => Reflect.get(window, "samples")),
  );
  await click(page, "Sign out");
  const reviewer = {
    email: "review-" + process.env.REVIEW_FIXTURE + "@example.invalid",
    password: process.env.REVIEW_FIXTURE + "T1",
  };
  await signIn(page, reviewer.email, reviewer.password);
  await expect(page.getByText(/How many lanterns/)).toHaveCount(0);
  await click(page, "Reviews");
  await click(page, "Claim next");
  await expect(page.getByLabel("Proposed answer")).toBeVisible();
  await page
    .getByLabel("Private feedback")
    .fill("Checked against synthetic fixture.");
  await page
    .getByLabel("Proposed answer")
    .fill("Reviewed count of seventeen turquoise lanterns.");
  await click(page, "Approve");
  await expect(page.getByText(/Decision recorded/)).toBeVisible();
  await click(page, "Role management");
  await expect(page.getByText("Review change")).toBeVisible();
  await page.getByLabel("User ID").fill(member);
  await page.locator("select[name=role]").selectOption("viewer");
  await click(page, "Review change");
  await click(page, "Assign");
  await expect(page.getByText(/assigned to user/)).toBeVisible();
  await page.locator("select[name=action]").selectOption("revoke");
  await click(page, "Review change");
  await click(page, "Revoke");
  await expect(
    page.getByText("Role 'viewer' revoked", { exact: true }),
  ).toBeVisible();
  await page.getByText("Open by document ID").click();
  await page.getByLabel("Document ID", { exact: true }).fill(documentId);
  await click(page, "Open document");
  await expect(page.getByRole("heading", { name: "Prism.txt" })).toBeVisible();
  await expect(button(page, "Start document chat")).toHaveCount(0);
  await click(page, "Library");
  await click(page, "Add document");
  await click(page, "Paste text");
  await page.getByLabel("Title", { exact: true }).fill("Disposable");
  await page
    .getByLabel("Document text")
    .fill("This is a synthetic document for deletion.");
  await page.getByRole("checkbox").check();
  await click(page, "Add to library");
  await expect(
    page.locator("[role=status]").filter({ hasText: "Indexed" }),
  ).toBeVisible();
  await click(page, "Delete document");
  await click(page, "Delete");
  await expect(page.getByText("Your library is empty")).toBeVisible();
  await click(page, "Sign out");
  await signIn(page, email, password);
  await page.getByRole("button", { name: /How many lanterns/ }).click();
  await expect(page.getByText("Approved by a reviewer")).toBeVisible();
  await expect(
    page.getByText("Reviewed count of seventeen turquoise lanterns."),
  ).toBeVisible();
  await expect(page.locator(".context")).toContainText("Prism.txt");
  await click(page, "Sign out");
  await expect(page.getByText("Welcome back")).toBeVisible();
  await expect(page.getByText(/Prism Station/)).toHaveCount(0);
  expect(errors).toEqual([]);
});

function pdfFixture() {
  let pdf = "%PDF-1.4\n";
  const stream = "BT /F1 12 Tf 10 50 Td (Refunds for 30 days) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Length " + stream.length + " >>\nstream\n" + stream + "\nendstream",
  ];
  let table = "xref\n0 6\n0000000000 65535 f \n";
  objects.forEach((value, i) => {
    table += String(pdf.length).padStart(10, "0") + " 00000 n \n";
    pdf += i + 1 + " 0 obj\n" + value + "\nendobj\n";
  });
  return (
    pdf +
    table +
    "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n" +
    pdf.length +
    "\n%%EOF"
  );
}

test("dropped files, indexing recovery, review conflict, rejection and revocation", async ({
  page,
  context,
}) => {
  const id = process.env.REVIEW_FIXTURE!,
    password = id + "T1";
  await page.goto("/");
  await signIn(page, "expiry-" + id + "@example.invalid", password);
  async function drop(
    name: string,
    mimeType: string,
    body: string,
    expected: string,
  ) {
    await click(page, "Add document");
    await page
      .locator(".drop")
      .drop({ files: { name, mimeType, buffer: Buffer.from(body) } });
    await page.getByRole("checkbox").check();
    await click(page, "Add to library");
    await expect(
      page.locator("[role=status]").filter({ hasText: expected }),
    ).toBeVisible({ timeout: 35000 });
  }
  await drop(
    "broken.pdf",
    "application/pdf",
    "%PDF-1.4\ninvalid synthetic data\n%%EOF",
    "Processing failed",
  );
  await click(page, "Library");
  await drop("guide.pdf", "application/pdf", pdfFixture(), "Indexed");
  await expect(
    page.getByText("Refunds for 30 days", { exact: false }),
  ).toBeVisible();
  await click(page, "Library");
  await drop(
    "research.md",
    "text/markdown",
    "# Synthetic guide\n\nPrism station stores lanterns.",
    "Indexed",
  );
  await startDocumentChat(page, "research.md");
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await submitForReview(page, "Is this uncertain evidence?");
  const reviewer = await context.newPage();
  await reviewer.goto("/");
  await signIn(reviewer, "review-" + id + "@example.invalid", password);
  await click(reviewer, "Reviews");
  await click(reviewer, "Claim next");
  await expect(reviewer.getByLabel("Proposed answer")).toBeVisible();
  // Deterministic stale response, followed by a real decision on the refreshed assignment.
  await reviewer.route(
    "**/decision",
    (r) =>
      r.fulfill({ status: 409, json: { error: { code: "REVIEW_CONFLICT" } } }),
    { times: 1 },
  );
  await click(reviewer, "Reject");
  await expect(
    reviewer.getByText(/Assignment or evidence changed/),
  ).toBeVisible();
  await click(reviewer, "Open assignment");
  await click(reviewer, "Reject");
  await expect(reviewer.getByText(/Decision recorded/)).toBeVisible();
  await page.bringToFront();
  await expect(page.getByText(/Answer rejected/)).toBeVisible({
    timeout: 30000,
  });
  await reviewer.bringToFront();
  await click(reviewer, "Role management");
  await reviewer.getByLabel("User ID").fill(id);
  await reviewer.locator("select[name=role]").selectOption("member");
  await reviewer.locator("select[name=action]").selectOption("revoke");
  await click(reviewer, "Review change");
  await click(reviewer, "Revoke");
  await expect(
    reviewer.getByText("Role 'member' revoked", { exact: true }),
  ).toBeVisible();
  await page.bringToFront();
  await page.evaluate(() =>
    window.dispatchEvent(new Event("visibilitychange")),
  );
  await expect(
    page.getByText("Access unavailable for this account.").first(),
  ).toBeVisible();
  await expect(message).toHaveCount(0);
  await expect(button(page, "Memory")).toHaveCount(0);
  await click(reviewer, "Sign out");
  await click(page, "Sign out");
});
test("expired access rotates once, then restricted UI denies direct navigation", async ({
  page,
}) => {
  test.setTimeout(185000);
  let refreshes = 0,
    expired = 0;
  page.on("response", (r) => {
    if (r.url().endsWith("/auth/refresh") && r.request().method() === "POST")
      refreshes++;
    if (r.url().endsWith("/auth/permissions") && r.status() === 401) expired++;
  });
  await page.goto("/");
  await signIn(
    page,
    "review-" + process.env.REVIEW_FIXTURE + "@example.invalid",
    process.env.REVIEW_FIXTURE + "T1",
  );
  await expect(button(page, "Role management")).toBeVisible();
  // Change only the AI entitlement on the successful permissions retry.
  // A visibility event during that in-flight request can be coalesced.
  await page.route("**/auth/permissions", async (route) => {
    if (!refreshes) return route.continue();
    const original = await route.fetch();
    expect(original.status()).toBe(200);
    const payload = await original.json();
    payload.data.aiAccess = "restricted";
    await route.fulfill({ response: original, json: payload });
  });
  // Real server TTL is 90 seconds. The permissions query refreshes every minute.
  await expect
    .poll(() => refreshes, { timeout: 145000, intervals: [1000] })
    .toBe(1);
  expect(expired).toBe(1);
  await expect(button(page, "Role management")).toBeVisible();
  await expect(page.getByText(/Live AI is limited/)).toBeVisible();
  await expect(page.getByLabel("Message", { exact: true })).toBeDisabled();
  await expect(button(page, "Research")).toHaveCount(0);
  await shot(page, "restricted");
  await page.evaluate(() => {
    history.pushState({}, "", "/research");
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await expect(
    page.getByText("Access unavailable for this account."),
  ).toBeVisible();
  await click(page, "Sign out");
  expect(refreshes).toBe(1);
});
