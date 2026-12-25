/**
 * MO-15 — browser E2E for read-only /budgets dashboard & nav visibility.
 * Fake data only. See tests/e2e/README.md.
 */
const { chromium } = require("playwright");
const assert = require("node:assert/strict");

const BASE = process.env.BASE_URL;

async function contextFor(browser, token) {
  const ctx = await browser.newContext();
  await ctx.addCookies([
    {
      name: "__Host-cc_session",
      value: token,
      domain: new URL(BASE).hostname,
      path: "/",
      secure: true,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  return ctx;
}

(async () => {
  const browser = await chromium.launch();
  const results = [];
  const step = async (name, fn) => {
    try {
      await fn();
      results.push(`PASS  ${name}`);
    } catch (e) {
      results.push(`FAIL  ${name}: ${e.message.split("\n")[0]}`);
    }
  };

  try {
    const maintCtx = await contextFor(browser, process.env.MAINT_TOKEN);
    const page = await maintCtx.newPage();

    await step("maintainer navigates to /budgets via sidebar and sees read-only budget sections", async () => {
      await page.goto(`${BASE}/dashboard`);
      const navMain = page.getByRole("navigation", { name: "Điều hướng chính" });
      await navMain.getByRole("link", { name: "Ngân sách" }).click();
      await page.waitForURL(`${BASE}/budgets`);
      await page.getByRole("heading", { name: /Ngân sách tháng/ }).waitFor();
      await page.getByTestId("budgets-readonly-banner").waitFor();
      await page.getByTestId("org-budgets-section").waitFor();
      await page.getByTestId("account-budgets-section").waitFor();
      // Read-only: zero forms inside main content
      assert.equal(await page.locator("main form").count(), 0);
    });

    const pmCtx = await contextFor(browser, process.env.PM_TOKEN);
    const pmPage = await pmCtx.newPage();

    await step("project_member does not see Ngân sách nav link and sees permission message on /budgets", async () => {
      await pmPage.goto(`${BASE}/budgets`);
      await pmPage.getByTestId("budgets-forbidden").waitFor();
      const navMain = pmPage.getByRole("navigation", { name: "Điều hướng chính" });
      assert.equal(await navMain.getByRole("link", { name: "Ngân sách" }).count(), 0);
    });
  } finally {
    await browser.close();
  }

  console.log(results.join("\n"));
  const failed = results.filter((r) => r.startsWith("FAIL")).length;
  console.log(`---\npassed=${results.length - failed} failed=${failed}`);
  process.exit(failed ? 1 : 0);
})();
