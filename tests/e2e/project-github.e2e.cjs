/**
 * P5-11 — browser E2E for read-only project GitHub page (/projects/[slug]/github):
 * Uses fake seeded project (`example-project`) and repo (`example-org/example-repo`, id 9000000901):
 * - maintainer opens page via project tab, sees PR #1, 7-char SHA with full title, summary "Lỗi",
 *   and failing `claude-review` check; no write buttons/forms;
 * - filtering "Tất cả" shows PR #2 Merged;
 * - viewer can view the page;
 * - unassigned project_member gets 404 and sees nothing.
 * Fake data only. See tests/e2e/README.md.
 */
const { chromium } = require("playwright");
const assert = require("node:assert/strict");

const BASE = process.env.BASE_URL;

async function contextFor(browser, token) {
  assert.ok(token, "session token env var is missing");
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

    await step("maintainer navigates via GitHub tab and sees PR #1, 7-char SHA, Lỗi summary, claude-review failure", async () => {
      await page.goto(`${BASE}/projects/example-project/tasks`);
      await page.getByRole("link", { name: "GitHub", exact: true }).click();
      await page.waitForURL(`${BASE}/projects/example-project/github`);
      await page.getByRole("heading", { name: /GitHub — Example Project/ }).waitFor();

      await page.getByTestId("repo-9000000901").getByText("example-org/example-repo").waitFor();

      const pr1 = page.getByTestId("pr-9000000901-1");
      await pr1.waitFor();
      assert.match(await pr1.innerText(), /#1/);
      assert.match(await pr1.innerText(), /feat: example open pull request/);

      const shaCode = pr1.locator("code", { hasText: "1111111" });
      await shaCode.waitFor();
      assert.equal(await shaCode.getAttribute("title"), "1111111111111111111111111111111111111111");

      const summaryCell = page.getByTestId("pr-9000000901-1-summary");
      assert.equal((await summaryCell.innerText()).trim(), "Lỗi");

      const failedCheck = pr1.locator('li[data-check-failure="true"]', { hasText: "claude-review" });
      await failedCheck.waitFor();
      assert.match(await failedCheck.innerText(), /example-app/);
      assert.match(await failedCheck.innerText(), /failure/);

      const ghLink = pr1.getByRole("link", { name: "Mở trên GitHub" });
      assert.equal(await ghLink.getAttribute("target"), "_blank");
      assert.equal(await ghLink.getAttribute("rel"), "noopener noreferrer");

      assert.equal(await page.getByTestId("pr-9000000901-2").count(), 0);
      assert.equal(await page.locator("main button").count(), 0);
      assert.equal(await page.locator("main form").count(), 0);
    });

    await step("filter 'Tất cả' reveals PR #2 Merged", async () => {
      await page.getByRole("link", { name: "Tất cả", exact: true }).click();
      await page.waitForURL(`${BASE}/projects/example-project/github?state=all`);

      const pr2 = page.getByTestId("pr-9000000901-2");
      await pr2.waitFor();
      assert.match(await pr2.innerText(), /#2/);
      assert.match(await pr2.innerText(), /Merged/);
    });

    const viewer = await contextFor(browser, process.env.VIEWER_TOKEN);
    const vpage = await viewer.newPage();

    await step("viewer can view seeded project GitHub page", async () => {
      await vpage.goto(`${BASE}/projects/example-project/github`);
      await vpage.getByRole("heading", { name: /GitHub — Example Project/ }).waitFor();
      await vpage.getByTestId("pr-9000000901-1").waitFor();
      assert.equal((await vpage.getByTestId("pr-9000000901-1-summary").innerText()).trim(), "Lỗi");
    });

    const admin = await contextFor(browser, process.env.ADMIN_TOKEN);
    const apage = await admin.newPage();

    await step("UXR-19: org_admin (project:repo_link) sees GitHub connection status card", async () => {
      await apage.goto(`${BASE}/projects/example-project/github`);
      const card = apage.getByTestId("github-connection-status-card");
      await card.waitFor();
      assert.match(await card.getByTestId("github-status-app").innerText(), /GitHub App: Chưa cấu hình/);
      assert.match(
        await card.getByTestId("github-status-app").innerText(),
        /GitHub App chưa được cấu hình trên server\. Liên hệ người vận hành\./,
      );
      assert.match(await card.getByTestId("github-status-webhook").innerText(), /Webhook: Đang tắt/);
      assert.match(
        await card.getByTestId("github-status-webhook").innerText(),
        /Webhook đang tắt: repo mới được cấp quyền sẽ không tự hiện\. Bấm Đồng bộ từ GitHub sau khi cấp quyền\./,
      );
    });

    await step("E2E-11: org_admin sees sync button, gets friendly error when App not configured, and can retry", async () => {
      const syncBtn = apage.getByTestId("sync-github-repos-btn");
      await syncBtn.waitFor();
      assert.equal((await syncBtn.innerText()).trim(), "Đồng bộ từ GitHub");
      assert.equal(await syncBtn.isDisabled(), false);

      await syncBtn.click();

      const alert = apage.getByTestId("link-repo-block").getByRole("alert");
      await alert.waitFor();
      assert.equal(
        (await alert.innerText()).trim(),
        "GitHub App chưa được cấu hình trên máy chủ (github_app_not_configured).",
      );

      await apage.getByRole("heading", { name: /GitHub — Example Project/ }).waitFor();
      assert.equal(await syncBtn.isDisabled(), false);
      assert.equal((await syncBtn.innerText()).trim(), "Đồng bộ từ GitHub");

      // Retry click works without breaking the page
      await syncBtn.click();
      await alert.waitFor();
      assert.equal(
        (await alert.innerText()).trim(),
        "GitHub App chưa được cấu hình trên máy chủ (github_app_not_configured).",
      );
      assert.equal(await syncBtn.isDisabled(), false);
    });

    await step("E2E-11: org_admin direct sync API returns 503 github_app_not_configured without leaking secrets", async () => {
      const syncRes = await admin.request.post(`${BASE}/api/projects/example-project/github/linkable-repos/sync`, {
        headers: { Origin: BASE },
        data: {},
      });
      assert.equal(syncRes.status(), 503);
      const syncText = await syncRes.text();
      const syncBody = JSON.parse(syncText);
      assert.equal(syncBody.message, "github_app_not_configured");
      assert.doesNotMatch(
        syncText,
        /appId|app_id|installationId|installation_id|privateKey|private_key|privateKeyFile|\.pem|BEGIN .*PRIVATE KEY/i,
      );
    });

    await step("E2E-11: org_admin sync API without Origin header is blocked by CSRF guard (403)", async () => {
      const csrfRes = await admin.request.post(`${BASE}/api/projects/example-project/github/linkable-repos/sync`, {
        data: {},
      });
      assert.equal(csrfRes.status(), 403);
    });

    await step("UXR-19: viewer does not see status card and gets 403 from status API", async () => {
      assert.equal(await vpage.getByTestId("github-connection-status-card").count(), 0);
      const statusRes = await viewer.request.get(`${BASE}/api/projects/example-project/github/status`);
      assert.equal(statusRes.status(), 403);
    });

    await step("E2E-11: viewer does not see sync button and gets 403 from sync API", async () => {
      assert.equal(await vpage.getByTestId("sync-github-repos-btn").count(), 0);
      const syncRes = await viewer.request.post(`${BASE}/api/projects/example-project/github/linkable-repos/sync`, {
        headers: { Origin: BASE },
        data: {},
      });
      assert.equal(syncRes.status(), 403);
    });

    const pm = await contextFor(browser, process.env.PM_TOKEN);
    const pmpage = await pm.newPage();

    await step("unassigned project_member gets 404 and cannot see project GitHub data", async () => {
      const pageRes = await pmpage.goto(`${BASE}/projects/example-project/github`);
      assert.equal(pageRes.status(), 404);
      assert.equal(await pmpage.getByTestId("pr-9000000901-1").count(), 0);

      const apiRes = await pm.request.get(`${BASE}/api/projects/example-project/github`);
      assert.equal(apiRes.status(), 404);
    });
  } finally {
    await browser.close();
  }

  console.log(results.join("\n"));
  const failed = results.filter((r) => r.startsWith("FAIL")).length;
  console.log(`---\npassed=${results.length - failed} failed=${failed}`);
  process.exit(failed ? 1 : 0);
})();
