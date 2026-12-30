/**
 * P6-06 + OPS-05 + P6-06b — browser E2E for release approvals, pending releases, and approval queues (read-only):
 * (a) org seed chưa có approval/manifest/train/hotfix → trang hiện banner + "Chưa có release manifest" + "Chưa có bản ghi duyệt" + 3 mục hàng đợi rỗng ("Chưa có train nào trong 14 ngày", "Không có hotfix nào đang mở", "Chỉ để xem. Deploy vẫn phải qua gate lúc deploy."), không có button/form;
 * (b) chèn 1 manifest hợp lệ + 1 biên nhận uat giả + 1 train + 1 hotfix (kèm justification secret marker) bằng psql qua child_process.execFileSync('psql', [...argv mảng...]) —
 *     tải lại: thấy thẻ release có digest, SHA 7 ký tự, lệnh `/approve-production sha256:…`, nút "Sao chép lệnh",
 *     thấy 3 phần hàng đợi (train, hotfix không lộ justification marker, hạn hiệu lực approval chỉ xem),
 *     không có <form>, không có button nào khác ngoài "Sao chép lệnh", và không có link github.com khi APPROVAL_REPO chưa cấu hình;
 * (c) viewer xem được;
 * (d) E2E-022: maintainer và viewer thấy đủ hai khung policy 09:00, 17:00 (Asia/Ho_Chi_Minh), không có bảng giới hạn theo project.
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

// Windows come from policies/approval-policy.yaml. The cutoff label depends on the clock, so it is not asserted.
async function assertPolicyWindows(page) {
  const section = page.getByTestId("release-trains-section");
  await section.getByText(/^Cửa sổ hôm nay \(.*09:00.*17:00.*Asia\/Ho_Chi_Minh/).waitFor();
  assert.equal(await page.getByTestId("project-train-overrides-section").count(), 0, "no project override is configured");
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

    await step("maintainer opens approvals: empty org shows banner, empty releases, empty receipts, no button/form", async () => {
      await page.goto(`${BASE}/approvals`);
      await page.getByRole("heading", { name: /Duyệt release/ }).waitFor();
      await page.getByText("Chỉ hiển thị. Quyết định được thực hiện bằng comment /approve-* trên PR.").waitFor();
      await page.getByText("Chưa có release manifest").waitFor();
      await page.getByText("Chưa có bản ghi duyệt").waitFor();
      await page.getByRole("heading", { name: "Release train" }).waitFor();
      await page.getByText("Chưa có train nào trong 14 ngày").waitFor();
      await page.getByRole("heading", { name: "Hotfix đang mở" }).waitFor();
      await page.getByText("Không có hotfix nào đang mở").waitFor();
      await page.getByRole("heading", { name: "Hạn hiệu lực approval" }).waitFor();
      await page.getByText("Chỉ để xem. Deploy vẫn phải qua gate lúc deploy.").waitFor();

      const buttonCount = await page.locator("main button").count();
      assert.equal(buttonCount, 0, "empty approvals page must not contain any button elements");
      const formCount = await page.locator("main form").count();
      assert.equal(formCount, 0, "approvals page must not contain any form elements");
    });

    await step("maintainer sees both policy windows and no project override", async () => {
      await assertPolicyWindows(page);
    });

    await step("insert fake valid manifest + UAT approval record via psql and reload", async () => {
      const dbUrl = process.env.DATABASE_URL;
      assert.ok(dbUrl, "DATABASE_URL is required");

      const digest = "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
      const canonicalJson = JSON.stringify({
        manifest_version: 1,
        project_slug: "proj-e2e",
        release_version: "0.1.0",
        kind: "release_train",
        target_sha: "0123456789abcdef0123456789abcdef01234567",
        images: [{ name: "api", ref: `ghcr.io/example-org/api@sha256:${"a".repeat(64)}` }],
        pipeline_runs: [{ workflow: "ci", run_id: "900000001" }],
        pull_requests: [1],
        migrations: ["0032_release_approval_receipts"],
        rollback_plan: "Roll back to previous image.",
        policy_version: "1.0.1",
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
        ins_manifest AS (
          INSERT INTO release_manifests (
            org_id, project_id, digest, target_sha, release_version, kind, canonical_json, created_by_github_user_id
          )
          SELECT org_id, project_id,
                 '${digest}',
                 '0123456789abcdef0123456789abcdef01234567',
                 '0.1.0', 'release_train', '${canonicalJson.replace(/'/g, "''")}', 900000099
            FROM org_proj
          ON CONFLICT (project_id, digest) DO NOTHING
          RETURNING id, org_id, project_id
        ),
        manifest AS (
          SELECT id, org_id, project_id FROM ins_manifest
          UNION ALL
          SELECT m.id, m.org_id, m.project_id
            FROM release_manifests m
            JOIN org_proj op ON op.project_id = m.project_id
           WHERE m.digest = '${digest}'
             AND NOT EXISTS (SELECT 1 FROM ins_manifest)
        )
        INSERT INTO release_approvals (
          org_id, project_id, manifest_id, environment, decision, target_sha, release_manifest_digest,
          pipeline_run_id, approver_github_user_id, source_comment_id, source_repo_id, source_comment_url, decided_at
        )
        SELECT org_id, project_id, id, 'uat', 'approved', '0123456789abcdef0123456789abcdef01234567',
               '${digest}',
               'TEST-pipeline-run-001', 900000099, 999999, 9000000901,
               'https://github.com/example-owner/example-repo/pull/1#issuecomment-999999',
               now()
        FROM manifest;
        -- Each statement needs its own CTE: a WITH clause is scoped to a single SQL statement.
        WITH org_proj AS (
          SELECT o.id AS org_id, p.id AS project_id
            FROM orgs o
            JOIN projects p ON p.org_id = o.id
           WHERE o.slug = 'org-test-a'
           ORDER BY p.slug
           LIMIT 1
        )
        INSERT INTO release_trains (org_id, project_id, train_date, state, opened_by_github_user_id)
        SELECT org_id, project_id, CURRENT_DATE, 'open', 900000099
        FROM org_proj
        ON CONFLICT (project_id, train_date, train_window) DO NOTHING;
        WITH org_proj AS (
          SELECT o.id AS org_id, p.id AS project_id
            FROM orgs o
            JOIN projects p ON p.org_id = o.id
           WHERE o.slug = 'org-test-a'
           ORDER BY p.slug
           LIMIT 1
        )
        INSERT INTO hotfixes (
          org_id, project_id, incident_id, severity, severity_justification, state, opened_by_github_user_id
        )
        SELECT org_id, project_id, 'INC-20261206-001', 'SEV1',
               'Fake outage TEST_JUSTIFICATION_SECRET_MARKER for E2E verification.',
               'INCIDENT_CONFIRMED', 900000099
        FROM org_proj
        ON CONFLICT (project_id, incident_id) DO NOTHING;
      `;

      execFileSync("psql", ["-w", "-X", "-q", "-d", dbUrl, "-c", insertSql]);

      await page.reload();
      await page.getByRole("heading", { name: /Duyệt release/ }).waitFor();

      // OPS-05 release card checks
      const card = page.getByTestId(`release-card-${digest}`);
      await card.waitFor();
      await card.getByText(`/approve-production ${digest}`).waitFor();
      await card.getByRole("button", { name: "Sao chép lệnh" }).waitFor();

      // Check all column headers of receipt table
      const headers = [
        "Môi trường",
        "Quyết định",
        "Commit (target_sha)",
        "Digest",
        "Pipeline run",
        "Người duyệt (GitHub ID số)",
        "Thời điểm quyết định",
        "Thời điểm ghi",
        "Nguồn",
      ];
      // Scope to the receipts table: the P6-06b approval-windows table reuses some headers and cells.
      const receipts = page.getByTestId("approval-receipts-section");
      for (const h of headers) {
        await receipts.getByRole("columnheader", { name: h, exact: true }).waitFor();
      }

      // Check row values
      await receipts.getByRole("cell", { name: "uat" }).waitFor();
      await receipts.getByRole("cell", { name: "approved" }).waitFor();
      await receipts.getByText("TEST-pipeline-run-001").waitFor();
      await receipts.getByRole("cell", { name: "900000099", exact: true }).waitFor();

      // Only Copy command button may exist, and zero forms
      const buttons = await page.locator("main button").allInnerTexts();
      assert.deepEqual(buttons.map((b) => b.trim()), ["Sao chép lệnh"]);
      const formCount = await page.locator("main form").count();
      assert.equal(formCount, 0, "approvals page must not contain any form elements");

      // APPROVAL_REPO is not configured in E2E, so sourceCommentUrl is null, no link to github.com
      const githubLinksCount = await page.locator("a[href*='github.com']").count();
      assert.equal(githubLinksCount, 0, "must not contain any link to github.com when APPROVAL_REPO is unconfigured");
      await page.getByRole("cell", { name: "—" }).first().waitFor();

      // P6-06b queues checks
      await page.getByTestId("release-trains-section").getByText("Đang mở (open)", { exact: true }).waitFor();
      await page.getByTestId("open-hotfixes-section").getByText("INC-20261206-001").waitFor();
      await page.getByTestId("approval-windows-section").getByText("Chỉ để xem. Deploy vẫn phải qua gate lúc deploy.").waitFor();
      const bodyText = await page.locator("body").innerText();
      assert.equal(bodyText.includes("TEST_JUSTIFICATION_SECRET_MARKER"), false, "hotfix justification marker must not appear in UI");
    });

    await step("viewer can view the approvals page", async () => {
      const viewerCtx = await contextFor(browser, process.env.VIEWER_TOKEN);
      const vpage = await viewerCtx.newPage();

      await vpage.goto(`${BASE}/approvals`);
      await vpage.getByRole("heading", { name: /Duyệt release/ }).waitFor();
      await vpage.getByText("Chỉ hiển thị. Quyết định được thực hiện bằng comment /approve-* trên PR.").waitFor();

      await vpage.getByTestId("release-card-sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef").waitFor();
      await assertPolicyWindows(vpage);
      const vreceipts = vpage.getByTestId("approval-receipts-section");
      await vreceipts.getByRole("cell", { name: "uat" }).waitFor();
      await vreceipts.getByRole("cell", { name: "approved" }).waitFor();
      await vreceipts.getByText("TEST-pipeline-run-001").waitFor();

      const buttons = await vpage.locator("main button").allInnerTexts();
      assert.deepEqual(buttons.map((b) => b.trim()), ["Sao chép lệnh"]);
      const formCount = await vpage.locator("main form").count();
      assert.equal(formCount, 0, "approvals page for viewer must not contain forms");

      const githubLinksCount = await vpage.locator("a[href*='github.com']").count();
      assert.equal(githubLinksCount, 0, "must not contain any link to github.com");
    });
  } finally {
    await browser.close();
  }

  for (const r of results) console.log(r);
  if (results.some((r) => r.startsWith("FAIL"))) process.exit(1);
})();
