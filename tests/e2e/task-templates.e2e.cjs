/**
 * UXR-4 — browser E2E for quick task creation from template & contract copy/paste:
 * Maintainer selects "Sửa lỗi" template, enters 1 allowed path, submits ->
 * navigates to task detail page where step 1 "Hợp đồng" shows "Chờ duyệt".
 * Fake data only. See tests/e2e/README.md.
 */
const { chromium } = require("playwright");
const assert = require("node:assert/strict");

const BASE = process.env.BASE_URL;
const COOKIE = "__Host-cc_session";

async function contextFor(browser, token) {
  const ctx = await browser.newContext();
  await ctx.addCookies([
    {
      name: COOKIE,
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
    const maint = await contextFor(browser, process.env.MAINT_TOKEN);
    const maintPage = await maint.newPage();

    await step("maintainer creates the fixture project via API", async () => {
      const p = await maint.request.post(`${BASE}/api/projects`, {
        data: { slug: "task-templates-e2e", name: "Task Templates E2E" },
        headers: { Origin: BASE }, // API requires Origin === PUBLIC_BASE_URL (CSRF guard)
      });
      assert.ok(p.ok() || p.status() === 409, `create project: ${p.status()} ${await p.text()}`);
    });

    await step("maintainer creates task with Sửa lỗi template and 1 allowed path", async () => {
      await maintPage.goto(`${BASE}/projects/task-templates-e2e/tasks`);
      await maintPage.getByTestId("toggle-create-task-panel").click(); // the create form is collapsed by default (UXR-2)
      await maintPage.getByTestId("create-task-template").selectOption("bugfix");
      await maintPage.getByTestId("create-task-template-hint").waitFor();
      await maintPage.getByLabel("Tiêu đề").fill("Fix login redirect bug");
      await maintPage.getByLabel("Mô tả").fill("Redirect loops after sign in");
      await maintPage.getByTestId("create-task-allowed-paths").fill("apps/web/app/login/page.tsx");
      await maintPage.getByRole("button", { name: "Tạo task" }).click();

      await maintPage.waitForURL(`${BASE}/projects/task-templates-e2e/tasks/1`);
      await maintPage.getByTestId("dispatch-step-contract").filter({ hasText: "Chờ duyệt" }).waitFor();
    });

    await step("contract form supports paste validation and template confirmation", async () => {
      await maintPage.getByTestId("step-contract-link").click();
      await maintPage.waitForURL(`${BASE}/projects/task-templates-e2e/tasks/1/contract`);

      await maintPage.getByTestId("paste-contract-btn").click();
      await maintPage.getByTestId("paste-contract-textarea").fill("{invalid-json");
      await maintPage.getByTestId("paste-contract-apply").click();
      await maintPage.getByTestId("paste-contract-error").filter({ hasText: "Cú pháp JSON không hợp lệ" }).waitFor();
      await maintPage.getByTestId("paste-contract-close").click();

      await maintPage.getByTestId("contract-template-select").selectOption("tests");
      await maintPage.getByTestId("apply-template-btn").click();
      await maintPage.getByTestId("apply-template-confirm").waitFor();
      await maintPage.getByTestId("confirm-apply-template-btn").click();
      const ac0 = await maintPage.getByTestId("contract-ac-input-0").inputValue();
      assert.equal(ac0, "Test mới chạy được và pass");
    });

    await maint.close();
  } finally {
    await browser.close();
  }

  for (const r of results) console.log(r);
  if (results.some((r) => r.startsWith("FAIL"))) process.exit(1);
})();
