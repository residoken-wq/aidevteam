/**
 * QA-E2E-019 / MO-16C — browser E2E for the assisted run flow:
 * 1. Fake maintainer opens a TODO task in a project bound to fake repo `example-org/assisted-repo`
 *    (seeded via psql), selects `claude_code`, creates an assisted run, and verifies the brief
 *    on /runs/:id includes the O-06/O-10 reminder while redacting `test@example.com`.
 * 2. Fake viewer sees no "Giao chế độ assisted" button on the task page and no PR form on the
 *    RUNNING assisted run page.
 * 3. Fake maintainer submits:
 *    - `https://github.com/example-org/other-repo/pull/1` -> Vietnamese error, run not linked
 *    - `not-a-url` -> error / invalid URL, run not linked
 *    - `https://github.com/example-org/assisted-repo/pull/42` -> linked with rel="noopener noreferrer",
 *      run status updates to SUCCEEDED.
 *
 * Fake data only. See tests/e2e/README.md.
 */
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");

const BASE = process.env.BASE_URL;
const COOKIE = "__Host-cc_session";

async function contextFor(browser, token) {
  assert.ok(token, "session token is missing");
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

function runPsql(sql) {
  const dbUrl = process.env.DATABASE_URL;
  assert.ok(dbUrl, "DATABASE_URL is required");
  execFileSync("psql", ["-w", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-d", dbUrl, "-c", sql]);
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

  const projSlug = `assisted-e2e-${Date.now().toString(36)}`;
  let runUrl = "";
  let taskUrl = "";

  try {
    const mctx = await contextFor(browser, process.env.MAINT_TOKEN);
    const mpage = await mctx.newPage();

    await step("maintainer creates project, binds fake repo, creates TODO task, starts assisted run with claude_code", async () => {
      await mpage.goto(`${BASE}/projects`);
      await mpage.getByLabel("Mã (slug)").fill(projSlug);
      await mpage.getByLabel("Tên").fill("Assisted E2E Project");
      await mpage.getByRole("button", { name: "Tạo dự án" }).click();
      await mpage.getByRole("link", { name: projSlug }).first().waitFor();

      runPsql(`
        INSERT INTO github_repositories (id, full_name, private, archived, default_branch)
        VALUES (900009901, 'example-org/assisted-repo', true, false, 'main')
        ON CONFLICT (id) DO NOTHING;

        INSERT INTO project_repositories (org_id, project_id, repo_id)
        SELECT p.org_id, p.id, 900009901
          FROM projects p
          JOIN orgs o ON o.id = p.org_id
         WHERE o.slug = 'org-test-a' AND p.slug = '${projSlug}'
        ON CONFLICT DO NOTHING;
      `);

      await mpage.goto(`${BASE}/projects/${projSlug}/tasks`);
      await mpage.getByTestId("toggle-create-task-panel").click();
      const createForm = mpage.getByRole("form", { name: "Tạo task" });
      await createForm.getByLabel("Tiêu đề").fill("Task Assisted E2E");
      await createForm.getByLabel("Mô tả").fill("Liên hệ test@example.com để kiểm tra redaction");
      await createForm.getByRole("button", { name: "Tạo task" }).click();
      await mpage.waitForURL(new RegExp(`/projects/${projSlug}/tasks/\\d+`));
      taskUrl = mpage.url();

      // Move task #1 to TODO via Kanban board
      await mpage.goto(`${BASE}/projects/${projSlug}/tasks`);
      const card = mpage.getByTestId("task-1");
      await card.waitFor();
      const actions = card.getByTestId("task-1-actions");
      if ((await actions.getAttribute("open")) === null) {
        await actions.locator("summary", { hasText: "Thao tác" }).click();
      }
      await card.getByLabel("Chuyển sang").selectOption({ label: "Cần làm" });
      await Promise.all([
        mpage.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/tasks/1/transitions")),
        card.getByRole("button", { name: "Chuyển", exact: true }).click(),
      ]);
      await mpage.getByTestId("col-TODO").getByTestId("task-1").waitFor();

      // Open task detail page and start assisted run with claude_code
      await mpage.goto(taskUrl);
      await mpage.getByLabel("Công cụ chạy local").selectOption("claude_code");
      await mpage.getByRole("button", { name: "Giao chế độ assisted" }).click();
      await mpage.waitForURL(/\/runs\/[0-9a-f-]{36}/);
      runUrl = mpage.url();

      await mpage.getByTestId("run-status").filter({ hasText: "RUNNING" }).waitFor();
      const briefEl = mpage.getByTestId("assisted-brief-text");
      await briefEl.waitFor();
      const briefText = await briefEl.innerText();
      assert.match(briefText, /O-06/, "Brief must include O-06 reminder");
      assert.match(briefText, /O-10/, "Brief must include O-10 reminder");
      assert.equal(briefText.includes("test@example.com"), false, "Brief must redact test@example.com");
    });

    const vctx = await contextFor(browser, process.env.VIEWER_TOKEN);
    const vpage = await vctx.newPage();

    await step("viewer sees no Giao chế độ assisted button and no PR form", async () => {
      assert.ok(taskUrl, "taskUrl should be set");
      assert.ok(runUrl, "runUrl should be set");

      await vpage.goto(taskUrl);
      await vpage.getByRole("heading", { name: /^Task #1/ }).waitFor();
      assert.equal(await vpage.getByRole("button", { name: "Giao chế độ assisted" }).count(), 0);
      assert.equal(await vpage.getByTestId("assisted-run-section").count(), 0);

      await vpage.goto(runUrl);
      await vpage.getByTestId("run-status").waitFor();
      assert.equal(await vpage.getByTestId("assisted-pr-form").count(), 0);
    });

    await step("maintainer PR URL validation and linking updates status", async () => {
      assert.ok(runUrl, "runUrl should be set");
      const panel = mpage.getByTestId("assisted-run-panel");
      const form = mpage.getByTestId("assisted-pr-form");
      const prInput = form.locator("#assisted-pr-url");
      const submitBtn = form.getByRole("button", { name: "Gắn link PR" });

      // 1. Wrong repo URL -> Vietnamese error, run not linked
      await prInput.fill("https://github.com/example-org/other-repo/pull/1");
      const [wrongRepoRes] = await Promise.all([
        mpage.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/assisted-pr")),
        submitBtn.click(),
      ]);
      assert.equal(wrongRepoRes.status(), 422);
      const alertEl = form.getByRole("alert");
      await alertEl.waitFor();
      assert.ok((await alertEl.innerText()).trim().length > 0, "Expected Vietnamese error message");
      assert.equal(await panel.getByTestId("assisted-pr-linked").count(), 0);

      // 2. Malformed URL -> error / invalid input, run not linked
      await prInput.fill("not-a-url");
      await submitBtn.click();
      const hasAlertOrInvalid =
        (await form.getByRole("alert").count()) > 0 ||
        (await prInput.evaluate((el) => !el.validity.valid));
      assert.equal(hasAlertOrInvalid, true, "Malformed URL must show error or fail URL validation");
      assert.equal(await panel.getByTestId("assisted-pr-linked").count(), 0);

      // 3. Valid repo PR URL -> linked with rel="noopener noreferrer", status updates
      await prInput.fill("https://github.com/example-org/assisted-repo/pull/42");
      const [okRes] = await Promise.all([
        mpage.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/assisted-pr")),
        submitBtn.click(),
      ]);
      assert.equal(okRes.status(), 200);

      const linkedBox = panel.getByTestId("assisted-pr-linked");
      await linkedBox.waitFor();
      const link = linkedBox.locator("a");
      assert.equal(await link.getAttribute("href"), "https://github.com/example-org/assisted-repo/pull/42");
      assert.equal(await link.getAttribute("rel"), "noopener noreferrer");

      await mpage.getByTestId("run-status").filter({ hasText: "SUCCEEDED" }).waitFor();
    });
  } finally {
    await browser.close();
  }

  console.log(results.join("\n"));
  const failed = results.filter((r) => r.startsWith("FAIL")).length;
  console.log(`---\npassed=${results.length - failed} failed=${failed}`);
  process.exit(failed ? 1 : 0);
})();
