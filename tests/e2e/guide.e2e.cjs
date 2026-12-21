/**
 * UXR-9 / UXR-20 / E2E-17 — browser E2E for /guide:
 * maintainer opens /guide, sees 7 main steps, glossary section, and 8 CSKH support steps,
 * clicks step 1 button to /projects, and clicks CSKH step 1 button to /support.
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
      results.push(`FAIL  ${name}: ${e.message.split("\n").filter(Boolean).slice(0, 4).join(" | ")}`);
    }
  };

  try {
    const maint = await contextFor(browser, process.env.MAINT_TOKEN);
    const page = await maint.newPage();

    await step("maintainer opens /guide and sees 7 steps and glossary", async () => {
      await page.goto(`${BASE}/guide`);
      await page.getByRole("heading", { name: "Hướng dẫn sử dụng" }).waitFor();

      for (let i = 1; i <= 7; i += 1) {
        await page.getByTestId(`guide-step-${i}`).waitFor();
      }

      const glossary = page.getByTestId("guide-glossary");
      await glossary.waitFor();
      const glossaryText = await glossary.innerText();
      assert.ok(glossaryText.includes("Dự án"), "glossary should explain Dự án");
      assert.ok(glossaryText.includes("Hợp đồng task"), "glossary should explain Hợp đồng task");
      assert.ok(glossaryText.includes("Lượt chạy"), "glossary should explain Lượt chạy");
    });

    await step("step 1 button navigates to /projects", async () => {
      await page.getByTestId("guide-step-1-link").click();
      await page.waitForURL(`${BASE}/projects`);
      await page.getByRole("heading", { name: /Dự án/ }).waitFor();
    });

    await step("guide-support-steps shows 8 CSKH steps and step 1 link navigates to /support", async () => {
      await page.goto(`${BASE}/guide`);
      const supportSection = page.getByTestId("guide-support-steps");
      await supportSection.waitFor();
      await supportSection.getByRole("heading", { name: "Hỗ trợ khách hàng (CSKH)" }).waitFor();

      const SUPPORT_STEP_COUNT = 8;
      const stepCount = await supportSection.locator("ol > li").count();
      assert.equal(stepCount, SUPPORT_STEP_COUNT, `Expected ${SUPPORT_STEP_COUNT} support steps, found ${stepCount}`);

      for (let i = 1; i <= SUPPORT_STEP_COUNT; i += 1) {
        await page.getByTestId(`guide-support-step-${i}`).waitFor();
        const link = page.getByTestId(`guide-support-step-${i}-link`);
        await link.waitFor();
        assert.equal(await link.getAttribute("href"), "/support", `guide-support-step-${i}-link must point to /support`);
      }

      await page.getByTestId("guide-support-step-1-link").click();
      await page.waitForURL(`${BASE}/support`);
      await page.locator("h1").first().waitFor();
      assert.equal(await page.locator("h1").count(), 1, "Expected exactly 1 h1 on /support");
    });
  } finally {
    await browser.close();
  }

  console.log(results.join("\n"));
  const failed = results.filter((r) => r.startsWith("FAIL")).length;
  console.log(`---\npassed=${results.length - failed} failed=${failed}`);
  process.exit(failed ? 1 : 0);
})();
