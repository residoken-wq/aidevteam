/**
 * UXR-1 — browser E2E for Project Hub (/projects/[slug]), shared tabs, and Project Workers (/projects/[slug]/workers):
 * - Clicking project name on /projects opens /projects/<slug> (overview hub), not /tasks;
 * - Shared project header & tabs show aria-current="page" on active tab and hide Thành viên for maintainer;
 * - Setup checklist renders 4 steps with statuses and highlights first incomplete step;
 * - Clicking step 2 action button opens /projects/<slug>/workers with project pre-filled & locked;
 * - Creating worker marks step 2 as "Xong" on overview;
 * - Viewer sees overview read-only; unassigned project_member gets 404.
 * Fake data only. See tests/e2e/README.md.
 */
const { chromium } = require("playwright");
const assert = require("node:assert/strict");

const BASE = process.env.BASE_URL;
const COOKIE = "__Host-cc_session";

async function contextFor(browser, token) {
  assert.ok(token, "session token env var is missing");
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
      results.push(`FAIL  ${name}: ${e.message.split("\n").filter(Boolean).slice(0, 4).join(" | ")}`);
    }
  };

  const PROJ_SLUG = "hub-e2e-proj";
  const PROJ_NAME = "Hub E2E Project";

  try {
    const maint = await contextFor(browser, process.env.MAINT_TOKEN);
    const page = await maint.newPage();

    await step("maintainer creates project and opens project hub from /projects list", async () => {
      await page.goto(`${BASE}/projects`);
      await page.getByLabel("Mã (slug)").fill(PROJ_SLUG);
      await page.getByLabel("Tên").fill(PROJ_NAME);
      await page.getByRole("button", { name: "Tạo dự án" }).click();
      const row = page.getByTestId(`project-${PROJ_SLUG}`);
      await row.waitFor();

      await row.getByRole("link", { name: PROJ_NAME }).click();
      await page.waitForURL(`${BASE}/projects/${PROJ_SLUG}`);
      await page.getByRole("heading", { level: 1, name: PROJ_NAME }).waitFor();
    });

    await step("shared tabs show aria-current='page' on Tổng quan and checklist renders 4 steps", async () => {
      const tabsNav = page.getByRole("navigation", { name: "Project tabs" });
      await tabsNav.waitFor();
      assert.equal(
        await tabsNav.getByRole("link", { name: "Tổng quan", exact: true }).getAttribute("aria-current"),
        "page",
      );
      assert.equal(await tabsNav.getByRole("link", { name: "Thành viên", exact: true }).count(), 0);

      const checklist = page.getByTestId("project-setup-checklist");
      await checklist.waitFor();
      assert.equal((await page.getByTestId("setup-step-github-status").innerText()).trim(), "Chưa xong");
      assert.equal((await page.getByTestId("setup-step-worker-status").innerText()).trim(), "Chưa xong");
      assert.equal((await page.getByTestId("setup-step-task-status").innerText()).trim(), "Chưa xong");
      assert.equal((await page.getByTestId("setup-step-todo_task-status").innerText()).trim(), "Chưa xong");
      assert.equal(await page.getByTestId("setup-step-github").getByTestId("setup-next-step-badge").count(), 1);
    });

    await step("clicking step 2 action opens Worker tab with project pre-filled and locked", async () => {
      await page.getByTestId("setup-step-worker-action").click();
      await page.waitForURL(`${BASE}/projects/${PROJ_SLUG}/workers`);

      const tabsNav = page.getByRole("navigation", { name: "Project tabs" });
      assert.equal(
        await tabsNav.getByRole("link", { name: "Worker", exact: true }).getAttribute("aria-current"),
        "page",
      );

      await page.getByText(/mock.*chạy giả để thử/i).waitFor();
      // The worker type <option> also mentions remote_coding, so scope to the explanatory paragraph.
      await page.locator("p", { hasText: /remote_coding.*agent code thật/i }).first().waitFor();

      const fixedSelect = page.getByTestId("worker-fixed-project");
      await fixedSelect.waitFor();
      assert.equal(await fixedSelect.isDisabled(), true);
      assert.equal(await fixedSelect.inputValue(), PROJ_SLUG);

      await page.getByLabel("Mã (slug)").fill("hub-e2e-worker");
      await page.getByLabel("Tên").fill("Hub E2E Worker");
      await page.getByLabel("Thư mục làm việc").fill("/srv/e2e/hub-worker");
      await page.getByRole("button", { name: "Tạo worker" }).click();
      const workerRow = page.getByTestId("worker-hub-e2e-worker");
      await workerRow.waitFor();
      await workerRow.locator("[data-status]").waitFor();
      await workerRow.getByText("Hướng dẫn kết nối").waitFor();
    });

    await step("returning to Tổng quan shows worker step as Xong with offline note", async () => {
      await page.getByTestId("project-tab-overview").click();
      await page.waitForURL(`${BASE}/projects/${PROJ_SLUG}`);
      assert.equal((await page.getByTestId("setup-step-worker-status").innerText()).trim(), "Xong");
      const note = page.getByTestId("setup-step-worker-note");
      await note.waitFor();
      assert.match((await note.innerText()).trim(), /Chưa có worker online — mở Hướng dẫn kết nối/);
    });

    const viewer = await contextFor(browser, process.env.VIEWER_TOKEN);
    const vpage = await viewer.newPage();
    await step("viewer sees hub and project workers read-only without create form", async () => {
      await vpage.goto(`${BASE}/projects/${PROJ_SLUG}`);
      await vpage.getByTestId("project-setup-checklist").waitFor();
      await vpage.getByTestId("project-tab-workers").click();
      await vpage.waitForURL(`${BASE}/projects/${PROJ_SLUG}/workers`);
      await vpage.getByTestId("worker-hub-e2e-worker").waitFor();
      assert.equal(await vpage.getByRole("button", { name: "Tạo worker" }).count(), 0);
    });

    const pm = await contextFor(browser, process.env.PM_TOKEN);
    const pmpage = await pm.newPage();
    await step("unassigned project_member gets 404 on project hub and project workers", async () => {
      const hubRes = await pmpage.goto(`${BASE}/projects/${PROJ_SLUG}`);
      assert.equal(hubRes.status(), 404);
      const workersRes = await pmpage.goto(`${BASE}/projects/${PROJ_SLUG}/workers`);
      assert.equal(workersRes.status(), 404);
    });
  } finally {
    await browser.close();
  }

  console.log(results.join("\n"));
  const failed = results.filter((r) => r.startsWith("FAIL")).length;
  console.log(`---\npassed=${results.length - failed} failed=${failed}`);
  process.exit(failed ? 1 : 0);
})();
