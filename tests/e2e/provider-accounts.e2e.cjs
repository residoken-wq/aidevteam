/**
 * P2-07 + MO-06b — browser E2E for provider accounts:
 * create without secretRef (shows "Chưa có", no key form for maintainer — SEC-3) →
 * direct API POST with secretRef refused (422) → edit name → archive; viewer is read-only.
 * Fake data only. See tests/e2e/README.md.
 */
const { chromium } = require("playwright");
const assert = require("node:assert/strict");

const BASE = process.env.BASE_URL;

async function contextFor(browser, token) {
  const ctx = await browser.newContext();
  await ctx.addCookies([{ name: "__Host-cc_session", value: token, domain: new URL(BASE).hostname, path: "/", secure: true, httpOnly: true, sameSite: "Lax" }]);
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
    const page = await (await contextFor(browser, process.env.MAINT_TOKEN)).newPage();
    page.on("dialog", (d) => d.accept());

    await step("maintainer creates a provider account without secretRef and sees missing badge and no key/usageMode buttons (SEC-3, GEM-5)", async () => {
      await page.goto(`${BASE}/provider-accounts`);
      assert.equal(await page.locator('input[name="secretRef"]').count(), 0);
      await page.getByText("Đổi chế độ: liên hệ org_admin hoặc Platform Operator.").first().waitFor();
      assert.equal(await page.getByRole("button", { name: "Đổi chế độ" }).count(), 0);
      await page.getByLabel("Mã (slug)").fill("claude-e2e");
      await page.getByLabel("Tên").fill("Claude E2E");
      await page.locator('select[name="provider"]').selectOption("anthropic");
      await page.getByRole("button", { name: "Tạo tài khoản" }).click();
      const row = page.getByTestId("pa-claude-e2e");
      await row.filter({ hasText: "Chưa có" }).waitFor();
      assert.equal(await row.locator('input[type="password"]').count(), 0);
    });

    await step("direct API request attempting to set secretRef is refused with 422", async () => {
      const res = await page.evaluate(async (base) => {
        const r = await fetch("/api/provider-accounts", {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: base },
          body: JSON.stringify({
            slug: "blocked-ref-e2e",
            name: "Blocked Ref",
            provider: "anthropic",
            secretRef: "env:AIDEV_SECRET_ANTHROPIC_E2E_BLOCKED",
          }),
        });
        return { status: r.status, text: await r.text() };
      }, BASE);
      assert.equal(res.status, 422);
      assert.ok(!res.text.includes("AIDEV_SECRET_ANTHROPIC_E2E_BLOCKED"));
      assert.equal(await page.getByTestId("pa-blocked-ref-e2e").count(), 0);
    });

    await step("edit account name and description without secretRef", async () => {
      const row = page.getByTestId("pa-claude-e2e");
      await row.getByRole("button", { name: "Sửa" }).click();
      assert.equal(await row.locator('input[name="secretRef"]').count(), 0);
      await row.locator('input[name="name"]').fill("Claude E2E Updated");
      await row.getByRole("button", { name: "Lưu" }).click();
      await page.getByTestId("pa-claude-e2e").filter({ hasText: "Claude E2E Updated" }).waitFor();
    });

    await step("archive the account", async () => {
      await page.getByTestId("pa-claude-e2e").getByRole("button", { name: "Lưu trữ" }).click();
      await page.getByTestId("pa-claude-e2e").waitFor({ state: "detached" });
    });

    const vpage = await (await contextFor(browser, process.env.VIEWER_TOKEN)).newPage();
    await step("viewer sees secret status badge but cannot create, edit, archive or change usageMode", async () => {
      await vpage.goto(`${BASE}/provider-accounts?archived=true`);
      await vpage.getByTestId("pa-claude-e2e").filter({ hasText: "Chưa có" }).waitFor();
      assert.equal(await vpage.getByRole("button", { name: "Tạo tài khoản" }).count(), 0);
      assert.equal(await vpage.getByRole("button", { name: "Sửa" }).count(), 0);
      assert.equal(await vpage.getByRole("button", { name: "Đổi chế độ" }).count(), 0);
    });

    if (process.env.ADMIN_TOKEN) {
      const apage = await (await contextFor(browser, process.env.ADMIN_TOKEN)).newPage();
      await step("org_admin sees Đổi chế độ button and confirmation dialog with consequence (GEM-5)", async () => {
        await apage.goto(`${BASE}/provider-accounts`);
        await apage.getByLabel("Mã (slug)").fill("google-gem5-e2e");
        await apage.getByLabel("Tên").fill("Google GEM5 E2E");
        await apage.locator('select[name="provider"]').selectOption("google");
        await apage.getByRole("button", { name: "Tạo tài khoản" }).click();
        const row = apage.getByTestId("pa-google-gem5-e2e");
        await row.waitFor();
        await row.getByTestId("change-usage-mode-google-gem5-e2e").click();
        await apage.getByText(/API: nền tảng gọi provider bằng key và tính vào ngân sách/).waitFor();
        await apage.getByRole("button", { name: "Không" }).click();
      });
    }
  } finally {
    await browser.close();
  }
  console.log(results.join("\n"));
  const failed = results.filter((r) => r.startsWith("FAIL")).length;
  console.log(`---\npassed=${results.length - failed} failed=${failed}`);
  process.exit(failed ? 1 : 0);
})();
