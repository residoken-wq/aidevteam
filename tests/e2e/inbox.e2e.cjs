/**
 * OPS-05 — browser E2E for Owner Inbox (/inbox) and home page link:
 * (a) mở /inbox trước khi chèn contract/escalation → thấy "Không có việc chờ" ở nhóm rỗng;
 * (b) chèn dữ liệu giả cho đủ 4 nhóm (release, PR có <script> trong title, task contract chờ duyệt, escalation) →
 *     trang chủ hiện link "Việc chờ Owner (N)", /inbox hiện tổng số và cả 4 bảng,
 *     <script> trong title PR hiển thị dạng text (không thực thi), không có <form>;
 * (c) viewer xem được.
 * Fake data only. See tests/e2e/README.md.
 */
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");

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

    await step("maintainer sees empty groups message on /inbox before inserting contract/escalation", async () => {
      await page.goto(`${BASE}/inbox`);
      await page.getByRole("heading", { name: /Việc chờ Owner/ }).waitFor();
      await page.getByTestId("inbox-total-count").waitFor();
      await page.getByTestId("inbox-contracts-section").getByText("Không có việc chờ").waitFor();
      await page.getByTestId("inbox-escalations-section").getByText("Không có việc chờ").waitFor();
    });

    const digest = "sha256:abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";

    await step("insert fake items for all 4 groups, verify home link and /inbox tables without XSS or forms", async () => {
      const dbUrl = process.env.DATABASE_URL;
      assert.ok(dbUrl, "DATABASE_URL is required");

      const canonicalJson = JSON.stringify({
        manifest_version: 1,
        project_slug: "proj-e2e-inbox",
        release_version: "0.9.0",
        kind: "release_train",
        target_sha: "abcdef0123456789abcdef0123456789abcdef01",
        images: [{ name: "api", ref: `ghcr.io/example-org/api@sha256:${"b".repeat(64)}` }],
        pipeline_runs: [{ workflow: "ci", run_id: "900000002" }],
        pull_requests: [91],
        migrations: [],
        rollback_plan: "Roll back image.",
        policy_version: "1.0.1",
      });

      const contractJson = JSON.stringify({
        version: 1,
        objective: "Test contract for inbox E2E",
        acceptanceCriteria: [{ id: "AC-1", text: "Done" }],
        allowedPaths: ["apps/web/**"],
        forbiddenPaths: [],
        testCommands: [["pnpm", "test"]],
        outOfScope: [],
      });

      const insertSql = `
        WITH org_proj AS (
          SELECT o.id AS org_id, p.id AS project_id
            FROM orgs o
            JOIN projects p ON p.org_id = o.id
           WHERE o.slug = 'org-test-a'
           ORDER BY p.slug
           LIMIT 1
        ),
        u AS (
          SELECT id AS user_id FROM users WHERE github_user_id = 900000003 LIMIT 1
        ),
        ins_repo AS (
          INSERT INTO github_repositories (id, installation_id, full_name, private, archived, default_branch)
          VALUES (900009801, 900009801, 'example-org/inbox-e2e-repo', true, false, 'main')
          ON CONFLICT (id) DO NOTHING
        ),
        ins_proj_repo AS (
          INSERT INTO project_repositories (org_id, project_id, repo_id)
          SELECT org_id, project_id, 900009801 FROM org_proj
          ON CONFLICT DO NOTHING
        ),
        ins_pr AS (
          INSERT INTO github_pull_requests (
            repo_id, number, gh_id, title, state, merged, draft, head_ref, head_sha, base_ref, base_sha, html_url, gh_updated_at
          ) VALUES (
            900009801, 91, 900009891, '<script>window.__inboxXss=1</script> Inbox PR 91', 'open', false, false,
            'feat/inbox', 'abcdef0123456789abcdef0123456789abcdef01', 'main', '1111111111111111111111111111111111111111',
            'https://github.com/example-org/inbox-e2e-repo/pull/91', now()
          )
          ON CONFLICT (repo_id, number) DO NOTHING
        ),
        ins_manifest AS (
          INSERT INTO release_manifests (
            org_id, project_id, digest, target_sha, release_version, kind, canonical_json, created_by_github_user_id
          )
          SELECT org_id, project_id, '${digest}', 'abcdef0123456789abcdef0123456789abcdef01',
                 '0.9.0', 'release_train', '${canonicalJson.replace(/'/g, "''")}', 900000003
            FROM org_proj
          ON CONFLICT (project_id, digest) DO NOTHING
        ),
        ins_task AS (
          INSERT INTO tasks (org_id, project_id, number, title, status, contract)
          SELECT org_id, project_id, 991, 'Task Contract Pending E2E', 'BACKLOG', '${contractJson.replace(/'/g, "''")}'::jsonb
            FROM org_proj
          ON CONFLICT (project_id, number) DO NOTHING
          RETURNING id, org_id, project_id
        ),
        task_row AS (
          SELECT id, org_id, project_id FROM ins_task
          UNION ALL
          SELECT t.id, t.org_id, t.project_id
            FROM tasks t
            JOIN org_proj op ON op.project_id = t.project_id
           WHERE t.number = 991 AND NOT EXISTS (SELECT 1 FROM ins_task)
        ),
        ins_review AS (
          INSERT INTO pr_reviews (
            org_id, project_id, task_id, repo_id, pr_number, head_sha, base_sha, status, verdict, requested_by
          )
          SELECT tr.org_id, tr.project_id, tr.id, 900009801, 91,
                 'abcdef0123456789abcdef0123456789abcdef01', '1111111111111111111111111111111111111111',
                 'completed', 'CHANGES_REQUIRED', u.user_id
            FROM task_row tr, u
          RETURNING id, org_id, task_id
        )
        INSERT INTO fix_loop_escalations (org_id, task_id, repo_id, pr_number, review_id, reason)
        SELECT org_id, task_id, 900009801, 91, id, 'max_attempts'
          FROM ins_review
        ON CONFLICT DO NOTHING;
      `;

      execFileSync("psql", ["-w", "-X", "-q", "-d", dbUrl, "-c", insertSql]);

      // Home page shows link "Việc chờ Owner (N)"
      await page.goto(`${BASE}/`);
      const homeLink = page.getByTestId("owner-inbox-link");
      await homeLink.waitFor();
      const homeLinkText = await homeLink.innerText();
      assert.match(homeLinkText, /^Việc chờ Owner \(\d+\)$/);
      const n = Number(/\d+/.exec(homeLinkText)[0]);
      assert.ok(n >= 4, `Expected at least 4 inbox items, got ${n}`);

      await homeLink.click();
      await page.waitForURL(/\/inbox/);
      await page.getByRole("heading", { name: /Việc chờ Owner/ }).waitFor();

      await page.getByTestId(`inbox-release-${digest}`).waitFor();
      await page.getByTestId("inbox-pr-900009801-91").waitFor();
      await page.getByText("<script>window.__inboxXss=1</script> Inbox PR 91").waitFor();
      await page.getByRole("cell", { name: "Task Contract Pending E2E", exact: true }).waitFor();
      await page.getByText("max_attempts").waitFor();

      const xssTriggered = await page.evaluate(() => Boolean(globalThis.window.__inboxXss));
      assert.equal(xssTriggered, false, "script tag in PR title must not execute");

      const formCount = await page.locator("main form").count();
      assert.equal(formCount, 0, "inbox page must not contain any form");
    });

    await step("viewer can view /inbox", async () => {
      const viewerCtx = await contextFor(browser, process.env.VIEWER_TOKEN);
      const vpage = await viewerCtx.newPage();

      await vpage.goto(`${BASE}/inbox`);
      await vpage.getByRole("heading", { name: /Việc chờ Owner/ }).waitFor();
      await vpage.getByTestId(`inbox-release-${digest}`).waitFor();
      await vpage.getByRole("cell", { name: "Task Contract Pending E2E", exact: true }).waitFor();

      const formCount = await vpage.locator("main form").count();
      assert.equal(formCount, 0, "inbox page for viewer must not contain any form");
    });
  } finally {
    await browser.close();
  }

  for (const r of results) console.log(r);
  if (results.some((r) => r.startsWith("FAIL"))) process.exit(1);
})();
