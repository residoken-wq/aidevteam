/**
 * UXR-15 — browser E2E for the beginner user journey:
 * 1. Open /dashboard with fake session: see QuickStartCard and nav groups (Làm việc / Theo dõi / Cấu hình).
 * 2. Create a new project via UI, open project overview: see setup checklist and project-tab-overview / project-tab-tasks.
 * 3. Create a mock worker bound to the project from the Worker tab.
 * 4. Tasks tab: click toggle-create-task-panel, select "bugfix" ("Sửa lỗi"), create task -> task detail shows dispatch-step-contract ("Đã có").
 * 5. Approve contract, move task to TODO, dispatch to mock worker from Kanban card (runs.e2e.cjs flow),
 *    wait for run to reach SUCCEEDED, and verify run-outcome-card with Vietnamese text.
 * 6. Open /guide: page loads with heading.
 * Fake data only. See tests/e2e/README.md.
 */
const { chromium } = require("playwright");
const { execFileSync } = require("node:child_process");
const assert = require("node:assert/strict");

const BASE = process.env.BASE_URL;
const COOKIE = "__Host-cc_session";
const PROJ_SLUG = "journey-e2e";
const PROJ_NAME = "Test Journey Project";
const WORKER_SLUG = "journey-e2e-worker";
const WORKER_NAME = "Test Journey Worker";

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

  const inCol = (page, status, n) => page.getByTestId(`col-${status}`).getByTestId(`task-${n}`);
  const openCardActions = async (card, n) => {
    const actions = card.getByTestId(`task-${n}-actions`);
    if ((await actions.getAttribute("open")) === null) {
      await actions.locator("summary", { hasText: "Thao tác" }).click();
    }
  };
  const moveVia = async (page, n, label) => {
    const card = page.getByTestId(`task-${n}`);
    await openCardActions(card, n);
    await card.getByLabel("Chuyển sang").selectOption({ label });
    // Optimistic board: wait for the server to commit before dispatching (else task_not_dispatchable can race).
    const done = page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes(`/tasks/${n}/transitions`));
    await card.getByRole("button", { name: "Chuyển", exact: true }).click();
    await done;
  };

  try {
    const maint = await contextFor(browser, process.env.MAINT_TOKEN);
    const page = await maint.newPage();
    page.on("dialog", (d) => d.accept());

    await step("1. /dashboard shows QuickStartCard and nav groups Làm việc / Theo dõi / Cấu hình", async () => {
      await page.goto(`${BASE}/dashboard`);
      const quickStart = page.getByTestId("dashboard-quick-start");
      await quickStart.waitFor();
      await quickStart.getByRole("heading", { name: "Bắt đầu nhanh" }).waitFor();

      const navMain = page.getByRole("navigation", { name: "Điều hướng chính" });
      await navMain.waitFor();
      await navMain.locator(".nav-section-title", { hasText: "Làm việc" }).waitFor();
      await navMain.locator(".nav-section-title", { hasText: "Theo dõi" }).waitFor();
      await navMain.locator(".nav-section-title", { hasText: "Cấu hình" }).waitFor();
    });

    await step("2. create project via UI and open overview with checklist and tabs", async () => {
      await page.goto(`${BASE}/projects`);
      await page.getByLabel("Mã (slug)").fill(PROJ_SLUG);
      await page.getByLabel("Tên").fill(PROJ_NAME);
      await page.getByRole("button", { name: "Tạo dự án" }).click();

      const row = page.getByTestId(`project-${PROJ_SLUG}`);
      await row.waitFor();
      await row.getByRole("link", { name: PROJ_NAME }).click();
      await page.waitForURL(`${BASE}/projects/${PROJ_SLUG}`);

      await page.getByTestId("project-setup-checklist").waitFor();
      await page.getByTestId("project-tab-overview").waitFor();
      await page.getByTestId("project-tab-tasks").waitFor();
    });

    await step("3. create mock worker bound to project from project Worker tab", async () => {
      await page.getByTestId("project-tab-workers").click();
      await page.waitForURL(`${BASE}/projects/${PROJ_SLUG}/workers`);

      await page.getByLabel("Mã (slug)").fill(WORKER_SLUG);
      await page.getByLabel("Tên").fill(WORKER_NAME);
      await page.getByLabel("Thư mục làm việc").fill("/srv/e2e/journey-worker");
      await page.getByRole("button", { name: "Tạo worker" }).click();

      await page.getByTestId(`worker-${WORKER_SLUG}`).waitFor();
    });

    await step("4. create task with bugfix template -> task detail shows pre-filled contract", async () => {
      await page.getByTestId("project-tab-tasks").click();
      await page.waitForURL(`${BASE}/projects/${PROJ_SLUG}/tasks`);

      await page.getByTestId("toggle-create-task-panel").click();
      await page.getByTestId("create-task-template").selectOption("bugfix");
      await page.getByTestId("create-task-template-hint").waitFor();
      await page.getByLabel("Tiêu đề").fill("Test Journey Fix Bug");
      await page.getByLabel("Mô tả").fill("Test Journey bug description");
      await page.getByTestId("create-task-allowed-paths").fill("apps/web/app/login/page.tsx");
      await page.getByRole("button", { name: "Tạo task" }).click();

      await page.waitForURL(`${BASE}/projects/${PROJ_SLUG}/tasks/1`);
      await page.getByTestId("dispatch-step-contract").filter({ hasText: "Đã có" }).waitFor();
    });

    await step("5. approve contract, dispatch to mock worker, wait for SUCCEEDED and run-outcome-card", async () => {
      await page.getByTestId("step-contract-link").click();
      await page.waitForURL(`${BASE}/projects/${PROJ_SLUG}/tasks/1/contract`);

      await page.getByTestId("approve-contract-btn").click();
      await page.getByTestId("approval-status").filter({ hasText: "Đã duyệt bởi" }).waitFor();

      await page.goto(`${BASE}/projects/${PROJ_SLUG}/tasks`);
      await inCol(page, "BACKLOG", 1).waitFor();
      await moveVia(page, 1, "Cần làm");
      await inCol(page, "TODO", 1).waitFor();

      const card = inCol(page, "TODO", 1);
      await openCardActions(card, 1);
      const dispatchButton = card.getByRole("button", { name: "Chạy mock", exact: true });
      await dispatchButton.waitFor();
      await dispatchButton.click();

      const confirmDialog = page.locator("dialog[open]");
      if ((await confirmDialog.count()) > 0) {
        await confirmDialog.getByRole("button", { name: "Xác nhận" }).click();
      }

      await page.waitForURL(/\/runs\/[0-9a-f-]{36}/);
      const runMatch = page.url().match(/\/runs\/([0-9a-f-]{36})/);
      assert.ok(runMatch, `unexpected run URL: ${page.url()}`);
      const runId = runMatch[1];

      const statusEl = page.getByTestId("run-status");
      await statusEl.waitFor();

      // Poll briefly in case MOCK_WORKER_ENABLED=true in the environment.
      for (let i = 0; i < 3; i += 1) {
        const text = (await statusEl.textContent()) || "";
        if (text.includes("SUCCEEDED")) break;
        await page.waitForTimeout(500);
        await page.reload();
        await statusEl.waitFor();
      }

      // run-local.sh starts API with MOCK_WORKER_ENABLED=false; complete the mock run via psql if still QUEUED.
      const currentStatus = (await statusEl.textContent()) || "";
      if (!currentStatus.includes("SUCCEEDED") && process.env.DATABASE_URL) {
        assert.match(runId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
        const sql = `UPDATE agent_runs SET status = 'SUCCEEDED', started_at = COALESCE(started_at, now()), finished_at = now(), output_summary = 'Test Journey mock run succeeded' WHERE id = '${runId}'::uuid;`;
        execFileSync("psql", ["-w", "-X", "-q", "-d", process.env.DATABASE_URL, "-c", sql]);
        await page.reload();
        await statusEl.waitFor();
      }

      assert.match(await statusEl.textContent(), /SUCCEEDED/, "Run status should reach SUCCEEDED");
      assert.match(await statusEl.textContent(), /Thành công/, "Run status should display Vietnamese label");

      const outcomeCard = page.getByTestId("run-outcome-card");
      await outcomeCard.waitFor();
      const outcomeText = await outcomeCard.innerText();
      assert.ok(outcomeText.includes("Kết quả & việc tiếp theo"), "outcome card heading missing");
      assert.ok(outcomeText.includes("Thành công"), "outcome card should show Thành công");
      assert.ok(outcomeText.includes("Worker đã hoàn thành lượt chạy."), "outcome card should show Vietnamese hint");
    });

    await step("6. /guide opens successfully", async () => {
      await page.goto(`${BASE}/guide`);
      await page.getByRole("heading", { name: "Hướng dẫn sử dụng" }).waitFor();
      await page.getByTestId("guide-step-1").waitFor();
    });

    await maint.close();
  } finally {
    await browser.close();
  }

  console.log(results.join("\n"));
  const failed = results.filter((r) => r.startsWith("FAIL")).length;
  console.log(`---\npassed=${results.length - failed} failed=${failed}`);
  process.exit(failed ? 1 : 0);
})();
