/**
 * QA-E2E-020 / P9-01C — browser E2E for release docs drafts review/publish:
 * DOCS_DRAFT_ENABLED is off in E2E, so a DRAFT row is seeded via psql (valid DocsDraftContentSchema):
 * 1. Submitting "Sinh bản nháp" with the flag off shows a readable Vietnamese error and creates no row.
 * 2. Content is plain text: summary contains `<img src=x onerror=alert(1)>`, rendered as literal text with no <img>.
 * 3. viewer: sees list, detail and DRAFT banner; no generate form, no "Đánh dấu đã rà soát", no "Xuất bản".
 * 4. maintainer (not org_admin): clicks "Đánh dấu đã rà soát" -> REVIEWED; no "Xuất bản" button.
 * 5. org_admin: clicks "Xuất bản" -> PUBLISHED; notice says no file is written and GitHub is not called.
 *
 * Fake data only. See tests/e2e/README.md.
 */
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");

const BASE = process.env.BASE_URL;
const COOKIE = "__Host-cc_session";
const XSS_PAYLOAD = "<img src=x onerror=alert(1)>";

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
  return execFileSync("psql", ["-w", "-X", "-q", "-t", "-A", "-v", "ON_ERROR_STOP=1", "-d", dbUrl, "-c", sql], {
    encoding: "utf8",
  }).trim();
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

  const projSlug = `docs-drafts-e2e-${Date.now().toString(36)}`;
  const projName = "Docs Drafts E2E Project";
  const draftId = randomUUID();

  try {
    const mctx = await contextFor(browser, process.env.MAINT_TOKEN);
    const mpage = await mctx.newPage();

    const vctx = await contextFor(browser, process.env.VIEWER_TOKEN);
    const vpage = await vctx.newPage();
    const viewerDialogs = [];
    vpage.on("dialog", async (d) => {
      viewerDialogs.push(d.message());
      await d.dismiss();
    });

    const actx = await contextFor(browser, process.env.ADMIN_TOKEN);
    const apage = await actx.newPage();

    await step("maintainer creates fake project and sees Vietnamese error when generating with DOCS_DRAFT_ENABLED off", async () => {
      await mpage.goto(`${BASE}/projects`);
      await mpage.getByRole("heading", { name: /^Dự án/ }).waitFor();
      await mpage.getByLabel("Mã (slug)").fill(projSlug);
      await mpage.getByLabel("Tên").fill(projName);
      await mpage.getByRole("button", { name: "Tạo dự án" }).click();
      await mpage.getByTestId(`project-${projSlug}`).waitFor();

      await mpage.goto(`${BASE}/projects/${projSlug}/docs-drafts`);
      await mpage.getByRole("heading", { name: `Bản nháp tài liệu phát hành — ${projName}` }).waitFor();
      await mpage.getByTestId("empty-docs-drafts").waitFor();

      const form = mpage.getByTestId("docs-draft-generate-form");
      await form.getByLabel("Phiên bản phát hành (X.Y.Z)").fill("1.0.0");
      await form.getByLabel("Target SHA (40 ký tự hex)").fill("0123456789abcdef0123456789abcdef01234567");

      const [res] = await Promise.all([
        mpage.waitForResponse((r) => r.request().method() === "POST" && r.url().includes(`/projects/${projSlug}/docs-drafts`)),
        mpage.getByTestId("docs-draft-generate-submit").click(),
      ]);
      assert.equal(res.status(), 403);

      const errEl = mpage.getByTestId("docs-draft-generate-error");
      await errEl.waitFor();
      const errText = await errEl.innerText();
      assert.match(errText, /đang tắt|DOCS_DRAFT_ENABLED/i);

      await mpage.getByTestId("empty-docs-drafts").waitFor();
      assert.equal(await mpage.locator('[data-testid^="docs-draft-row-"]').count(), 0);

      const dbCount = runPsql(`
        SELECT count(*)
          FROM docs_drafts d
          JOIN projects p ON p.id = d.project_id AND p.org_id = d.org_id
          JOIN orgs o ON o.id = p.org_id
         WHERE o.slug = 'org-test-a' AND p.slug = '${projSlug}';
      `);
      assert.equal(dbCount, "0", "generating with flag off must create no row");
    });

    await step("seed DRAFT row via psql with valid DocsDraftContentSchema and XSS summary payload", async () => {
      const content = {
        statusBanner: "DRAFT — chưa được duyệt",
        releaseNotes: {
          title: "Release 1.2.0 E2E",
          summary: `Kiểm thử văn bản thuần: ${XSS_PAYLOAD} không được thực thi.`,
          highlights: [
            { category: "feat", description: "Thêm màn hình rà soát bản nháp tài liệu phát hành" },
          ],
          knownIssues: ["Cờ DOCS_DRAFT_ENABLED đang tắt trên môi trường E2E"],
          rollbackNotes: "Khôi phục về phiên bản 1.1.0 nếu cần.",
        },
        faqEntries: [
          {
            question: "Ai có quyền xuất bản bản nháp?",
            answer: "Chỉ org_admin sau khi bản nháp đã được rà soát.",
            affectedRoles: ["maintainer", "org_admin"],
            screenPath: `/projects/${projSlug}/docs-drafts`,
          },
        ],
        userDocChanges: [
          {
            changeSummary: "Bổ sung tab Tài liệu phát hành",
            screenPath: `/projects/${projSlug}/docs-drafts`,
            affectedRoles: ["viewer", "maintainer", "org_admin"],
            userGuideSection: "Tài liệu phát hành",
            updateGuidePage: false,
            status: "not_needed",
          },
        ],
      };

      const contentSql = JSON.stringify(content).replace(/'/g, "''");
      const inserted = runPsql(`
        INSERT INTO docs_drafts (
          id, org_id, project_id, release_version, target_sha, state,
          content, model, content_truncated, created_by
        )
        SELECT '${draftId}',
               p.org_id,
               p.id,
               '1.2.0',
               'abcdef0123456789abcdef0123456789abcdef01',
               'DRAFT',
               '${contentSql}'::jsonb,
               'claude-haiku-5-5',
               false,
               u.id
          FROM projects p
          JOIN orgs o ON o.id = p.org_id
          JOIN users u ON u.github_user_id = 900000001
         WHERE o.slug = 'org-test-a' AND p.slug = '${projSlug}'
        RETURNING id;
      `);
      assert.equal(inserted, draftId);
    });

    await step("viewer sees list, detail, DRAFT banner, plain-text XSS summary, and no write buttons", async () => {
      await vpage.goto(`${BASE}/projects/${projSlug}/docs-drafts`);
      await vpage.getByRole("heading", { name: `Bản nháp tài liệu phát hành — ${projName}` }).waitFor();

      const row = vpage.getByTestId(`docs-draft-row-${draftId}`);
      await row.waitFor();
      await vpage.getByTestId(`docs-draft-state-${draftId}`).filter({ hasText: "Bản nháp (DRAFT)" }).waitFor();

      assert.equal(await vpage.getByTestId("docs-draft-generate-section").count(), 0);
      assert.equal(await vpage.getByTestId("docs-draft-generate-form").count(), 0);
      assert.equal(await vpage.getByRole("button", { name: "Sinh bản nháp" }).count(), 0);

      await vpage.getByTestId(`docs-draft-detail-link-${draftId}`).click();
      await vpage.waitForURL(new RegExp(`/projects/${projSlug}/docs-drafts/${draftId}`));
      await vpage.getByRole("heading", { name: "Bản nháp release 1.2.0" }).waitFor();
      await vpage.getByTestId("docs-draft-detail-state").filter({ hasText: "Bản nháp (DRAFT)" }).waitFor();

      const banner = vpage.getByTestId("docs-draft-unapproved-banner");
      await banner.waitFor();
      assert.match(await banner.innerText(), /DRAFT — chưa được duyệt/);

      const notesSection = vpage.getByTestId("docs-draft-release-notes");
      await notesSection.waitFor();
      const notesText = await notesSection.innerText();
      assert.equal(notesText.includes(XSS_PAYLOAD), true, "XSS payload must render as literal plain text");
      assert.equal(await vpage.locator('img[src="x"]').count(), 0);
      assert.equal(await vpage.locator("img[onerror]").count(), 0);
      assert.equal(await notesSection.locator("img").count(), 0);
      assert.equal(viewerDialogs.length, 0, "XSS payload must not trigger any alert dialog");

      assert.equal(await vpage.getByTestId("docs-draft-review-btn").count(), 0);
      assert.equal(await vpage.getByRole("button", { name: "Đánh dấu đã rà soát" }).count(), 0);
      assert.equal(await vpage.getByTestId("docs-draft-publish-btn").count(), 0);
      assert.equal(await vpage.getByRole("button", { name: "Xuất bản" }).count(), 0);
    });

    await step("maintainer marks draft reviewed -> REVIEWED and sees no Xuất bản button", async () => {
      await mpage.goto(`${BASE}/projects/${projSlug}/docs-drafts/${draftId}`);
      await mpage.getByRole("heading", { name: "Bản nháp release 1.2.0" }).waitFor();
      await mpage.getByTestId("docs-draft-detail-state").filter({ hasText: "Bản nháp (DRAFT)" }).waitFor();

      const reviewBtn = mpage.getByRole("button", { name: "Đánh dấu đã rà soát" });
      await reviewBtn.waitFor();
      assert.equal(await mpage.getByRole("button", { name: "Xuất bản" }).count(), 0);

      const [reviewRes] = await Promise.all([
        mpage.waitForResponse((r) => r.request().method() === "POST" && r.url().includes(`/docs-drafts/${draftId}/review`)),
        reviewBtn.click(),
      ]);
      assert.equal(reviewRes.status(), 200);

      await mpage.getByTestId("docs-draft-detail-state").filter({ hasText: "Đã rà soát (REVIEWED)" }).waitFor();
      assert.equal(await mpage.getByTestId("docs-draft-unapproved-banner").count(), 0);
      assert.equal(await mpage.getByTestId("docs-draft-review-btn").count(), 0);
      assert.equal(await mpage.getByTestId("docs-draft-publish-btn").count(), 0);
      assert.equal(await mpage.getByRole("button", { name: "Xuất bản" }).count(), 0);
    });

    await step("org_admin publishes reviewed draft -> PUBLISHED with local-only notice", async () => {
      await apage.goto(`${BASE}/projects/${projSlug}/docs-drafts/${draftId}`);
      await apage.getByRole("heading", { name: "Bản nháp release 1.2.0" }).waitFor();
      await apage.getByTestId("docs-draft-detail-state").filter({ hasText: "Đã rà soát (REVIEWED)" }).waitFor();

      const publishBtn = apage.getByRole("button", { name: "Xuất bản" });
      await publishBtn.waitFor();

      const [publishRes] = await Promise.all([
        apage.waitForResponse((r) => r.request().method() === "POST" && r.url().includes(`/docs-drafts/${draftId}/publish`)),
        publishBtn.click(),
      ]);
      assert.equal(publishRes.status(), 200);

      await apage.getByTestId("docs-draft-detail-state").filter({ hasText: "Đã xuất bản (PUBLISHED)" }).waitFor();
      const publishedBanner = apage.getByTestId("docs-draft-published-banner");
      await publishedBanner.waitFor();
      const noticeText = await publishedBanner.innerText();
      assert.match(noticeText, /không tự ghi file/i);
      assert.match(noticeText, /gọi GitHub/i);

      assert.equal(await apage.getByTestId("docs-draft-publish-btn").count(), 0);
      assert.equal(await apage.getByTestId("docs-draft-review-btn").count(), 0);
    });
  } finally {
    await browser.close();
  }

  console.log(results.join("\n"));
  const failed = results.filter((r) => r.startsWith("FAIL")).length;
  console.log(`---\npassed=${results.length - failed} failed=${failed}`);
  process.exit(failed ? 1 : 0);
})();
