/**
 * UXR-9 / UXR-20 — browser E2E for /guide:
 * maintainer opens /guide, sees 7 steps and glossary section, clicks step 1 button to /projects.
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
  } finally {
    await browser.close();
  }

  console.log(results.join("\n"));
  const failed = results.filter((r) => r.startsWith("FAIL")).length;
  console.log(`---\npassed=${results.length - failed} failed=${failed}`);
  process.exit(failed ? 1 : 0);
})();
