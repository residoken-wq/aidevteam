/**
 * P8-UI-01 / P8-07C / P9-06B — Browser E2E for Support Knowledge Base, Tickets & Proposals Admin UI:
 * - org_admin creates KB draft, inspects content (XSS rendered as plain text), approves (ConfirmDialog),
 *   sees citation in search preview (snippet `**` rendered as plain text), archives (ConfirmDialog),
 *   and verifies archived doc disappears from search preview;
 * - viewer reads KB without write forms/buttons and cannot access tickets or KB proposals pages;
 * - org_admin views tickets list and detail (ticket seeded via POST /api/support/embed/tickets after
 *   signed-identity handshake);
 * - P8-07C: org_admin marks/unmarks manual duplicate link on near-duplicate ticket; viewer/pm denied;
 * - P9-06B: maintainer creates KB edit proposal from ticket, excerpt shown in untrusted frame,
 *   org_admin approves maintainer proposal, four-eyes blocks self-approval on UI and API (403
 *   self_review_forbidden), viewer/pm blocked from /kb/proposals;
 * - full tenant_hash and end_user_ref never appear in rendered HTML; no XSS execution;
 * - basic a11y checks (html[lang="vi"], single h1, accessible form labels, skip link).
 * Fake data only. See tests/e2e/README.md.
 */
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { createHmac, randomBytes } = require("node:crypto");

const BASE = process.env.BASE_URL;
const COOKIE = "__Host-cc_session";
const FAKE_SECRET = process.env.AIDEV_SECRET_SUPPORT_E2E;
const PROJECT_SLUG = `kb-tk-e2e-${Date.now().toString(36)}`;
const PRODUCT_SLUG = `kb-tk-app-${Date.now().toString(36)}`;
const HOST_ORIGIN = "https://support-host.example.com";
const FULL_TENANT_HASH = "a1b2c3d4" + "e".repeat(56);
const FULL_END_USER_REF = "usr_e2e_support_900000001";

function signIdentityToken(payload, secret) {
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sigB64 = createHmac("sha256", secret).update(payloadB64, "utf8").digest("base64url");
  return `${payloadB64}.${sigB64}`;
}

async function createFakeSupportTicket({ publishableKeyId, title, description, kind, evidence }) {
  const now = Math.floor(Date.now() / 1000);
  const identityToken = signIdentityToken(
    {
      v: 1,
      product: PRODUCT_SLUG,
      env: "staging",
      sub: FULL_END_USER_REF,
      tenant: FULL_TENANT_HASH,
      iat: now - 10,
      exp: now + 300,
      nonce: `e2e_tk_${randomBytes(12).toString("hex")}`,
    },
    FAKE_SECRET,
  );

  const hsRes = await fetch(`${BASE}/api/support/embed/handshake`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      publishable_key_id: publishableKeyId,
      host_origin: HOST_ORIGIN,
      sdk_version: "1.0.0",
      release_version: "1.0.0",
      identity_token: identityToken,
    }),
  });
  assert.equal(hsRes.status, 200, `handshake: ${hsRes.status}`);
  const hsData = await hsRes.json();
  assert.equal(hsData.anonymous, false);

  const tkRes = await fetch(`${BASE}/api/support/embed/tickets`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${hsData.conversation_token}`,
    },
    body: JSON.stringify({
      kind,
      title,
      description,
      evidence,
      evidence_consent: true,
    }),
  });
  assert.equal(tkRes.status, 201, `create ticket: ${tkRes.status}`);
  const tkData = await tkRes.json();
  assert.ok(tkData.id, "created ticket id must be returned");
  return tkData.id;
}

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

async function assertBasicA11y(page, path) {
  await page.locator("h1").waitFor();
  const lang = await page.evaluate(() => globalThis.document.documentElement.getAttribute("lang"));
  assert.equal(lang, "vi", `html lang must be 'vi' on ${path}`);

  const h1Count = await page.locator("h1").count();
  assert.equal(h1Count, 1, `Expected 1 h1 on ${path}, found ${h1Count}`);

  const missingLabels = await page.evaluate(() => {
    const controls = Array.from(
      globalThis.document.querySelectorAll('input:not([type="hidden"]), select, textarea'),
    );
    const unlabelled = [];
    for (const el of controls) {
      if (el.offsetParent === null && el.type !== "file") continue;
      const hasLabel =
        el.labels &&
        el.labels.length > 0 &&
        Array.from(el.labels).some((l) => l.textContent.trim().length > 0);
      const hasAriaLabel = Boolean(el.getAttribute("aria-label")?.trim());
      const ariaLabelledBy = el.getAttribute("aria-labelledby");
      const hasAriaLabelledBy = Boolean(
        ariaLabelledBy && globalThis.document.getElementById(ariaLabelledBy)?.textContent?.trim(),
      );
      if (!hasLabel && !hasAriaLabel && !hasAriaLabelledBy) {
        unlabelled.push({ tag: el.tagName, name: el.getAttribute("name") });
      }
    }
    return unlabelled;
  });
  assert.equal(
    missingLabels.length,
    0,
    `Controls without accessible names on ${path}: ${JSON.stringify(missingLabels)}`,
  );
}

(async () => {
  assert.ok(BASE, "BASE_URL is required");
  assert.ok(FAKE_SECRET, "AIDEV_SECRET_SUPPORT_E2E is required");

  const browser = await chromium.launch();
  const results = [];
  const step = async (name, fn) => {
    try {
      await fn();
      results.push(`PASS  ${name}`);
    } catch (e) {
      results.push(
        `FAIL  ${name}: ${e.message.split("\n").filter(Boolean).slice(0, 4).join(" | ")}`,
      );
    }
  };

  let publishableKeyId = "";
  let createdProductId = "";
  let createdTicketId = "";

  try {
    const adminCtx = await contextFor(browser, process.env.ADMIN_TOKEN);
    await adminCtx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE });
    const adminPage = await adminCtx.newPage();
    let xssAlerted = false;
    adminPage.on("dialog", async (d) => {
      xssAlerted = true;
      await d.dismiss();
    });

    await step("seed fake project, support product, staging env, and release via API", async () => {
      const headers = {
        "content-type": "application/json",
        origin: BASE,
        cookie: `${COOKIE}=${process.env.ADMIN_TOKEN}`,
      };

      const projRes = await fetch(`${BASE}/api/projects`, {
        method: "POST",
        headers,
        body: JSON.stringify({ slug: PROJECT_SLUG, name: "KB Tickets E2E Project" }),
      });
      assert.equal(projRes.status, 201, `create project: ${projRes.status}`);

      const prodRes = await fetch(`${BASE}/api/projects/${PROJECT_SLUG}/support-product`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          product_slug: PRODUCT_SLUG,
          display_name: "KB Tickets E2E Product",
          status: "active",
        }),
      });
      assert.equal(prodRes.status, 201, `create support product: ${prodRes.status}`);
      const prodData = await prodRes.json();
      createdProductId = prodData.id;
      assert.ok(createdProductId, "support product id must be returned");

      const envRes = await fetch(
        `${BASE}/api/projects/${PROJECT_SLUG}/support-product/environments`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            environment: "staging",
            allowed_origins: [HOST_ORIGIN],
            identity_verification_secret_ref: "env:AIDEV_SECRET_SUPPORT_E2E",
          }),
        },
      );
      assert.equal(envRes.status, 201, `create env: ${envRes.status}`);
      const envData = await envRes.json();
      publishableKeyId = envData.publishable_key_id;
      assert.match(publishableKeyId, /^pk_stg_/);

      const relRes = await fetch(
        `${BASE}/api/projects/${PROJECT_SLUG}/support-product/environments/staging/releases`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            release_version: "1.0.0",
            target_sha: "2".repeat(40),
            release_manifest_digest: `sha256:${"b".repeat(64)}`,
            deployed_at: "2026-12-07T01:00:00.000Z",
          }),
        },
      );
      assert.equal(relRes.status, 201, `create release: ${relRes.status}`);
    });

    await step("seed support ticket via signed handshake + POST /api/support/embed/tickets", async () => {
      createdTicketId = await createFakeSupportTicket({
        publishableKeyId,
        kind: "bug",
        title: "Lỗi màn hình <script>alert(1)</script>",
        description: "Test User 01 gặp lỗi <script>alert(2)</script> khi mở báo cáo.",
        evidence: {
          page: "/reports",
          payload: "<img src=x onerror=alert(1)>",
        },
      });
    });

    await step("org_admin creates KB draft, verifies XSS plain text, approves, sees search preview, archives, and disappears from search", async () => {
      await adminPage.goto(`${BASE}/support/${PROJECT_SLUG}`);
      await adminPage.getByTestId("support-nav-kb").waitFor();
      await adminPage.getByTestId("support-nav-tickets").waitFor();
      await adminPage.getByTestId("support-nav-kb").click();

      await adminPage.waitForURL(`${BASE}/support/${PROJECT_SLUG}/kb`);
      await assertBasicA11y(adminPage, `/support/${PROJECT_SLUG}/kb`);

      const createForm = adminPage.getByTestId("kb-create-form");
      await createForm.getByLabel(/Mã tài liệu/).fill("xss-guide");
      await createForm.getByLabel(/Tiêu đề/).fill("Hướng dẫn <script>alert(1)</script>");
      await createForm
        .getByLabel(/Nội dung/)
        .fill("Vui lòng kiểm tra từ khoá tracuue2e với **Test User 01** và <script>alert(1)</script>.");
      await adminPage.getByTestId("kb-create-submit").click();

      await adminPage.getByTestId("kb-create-success").waitFor();
      const row = adminPage.getByTestId("kb-doc-row-xss-guide-r1");
      await row.waitFor();
      assert.match(await row.innerText(), /Bản nháp/);

      // View content as plain text
      await row.getByRole("link", { name: "Xem nội dung" }).click();
      const bodyEl = adminPage.getByTestId("kb-doc-body");
      await bodyEl.waitFor();
      const bodyText = await bodyEl.innerText();
      assert.ok(bodyText.includes("<script>alert(1)</script>"));
      assert.ok(bodyText.includes("**Test User 01**"));
      assert.equal(await bodyEl.locator("script").count(), 0);
      assert.equal(await bodyEl.locator("strong").count(), 0);

      // Approve via ConfirmDialog
      await adminPage.locator('[data-testid^="kb-approve-"]').first().click();
      const approveDialog = adminPage.getByRole("dialog");
      await approveDialog.waitFor();
      await approveDialog.getByRole("button", { name: "Xác nhận duyệt" }).click();

      await adminPage.waitForFunction(() => {
        const el = globalThis.document.querySelector('[data-testid="kb-doc-row-xss-guide-r1"]');
        return Boolean(el && el.textContent && el.textContent.includes("Đã duyệt"));
      });
      assert.match(await row.innerText(), /900000001/);

      // Search preview finds approved doc and keeps ** and <script> as plain text
      const searchForm = adminPage.getByTestId("kb-search-form");
      await searchForm.getByLabel(/Câu hỏi/).fill("tracuue2e");
      await searchForm.getByLabel(/Phiên bản phát hành/).fill("1.0.0");
      await searchForm.getByRole("button", { name: "Tra cứu" }).click();

      const citationRow = adminPage.getByTestId("kb-citation-xss-guide");
      await citationRow.waitFor();
      const snippetCell = citationRow.locator('[data-testid^="kb-snippet-"]');
      const snippetText = await snippetCell.innerText();
      assert.ok(snippetText.includes("**tracuue2e**"), `Expected **tracuue2e** in snippet: ${snippetText}`);
      assert.equal(await snippetCell.locator("strong").count(), 0);
      assert.equal(await snippetCell.locator("script").count(), 0);

      // Archive via ConfirmDialog
      await adminPage.locator('[data-testid^="kb-archive-"]').first().click();
      const archiveDialog = adminPage.getByRole("dialog");
      await archiveDialog.waitFor();
      await archiveDialog.getByRole("button", { name: "Xác nhận lưu trữ" }).click();

      await adminPage.waitForFunction(() => {
        const el = globalThis.document.querySelector('[data-testid="kb-doc-row-xss-guide-r1"]');
        return Boolean(el && el.textContent && el.textContent.includes("Đã lưu trữ"));
      });

      // Archived doc disappears from search preview
      await adminPage.getByTestId("kb-search-empty").waitFor();
      assert.equal(await adminPage.getByTestId("kb-citation-xss-guide").count(), 0);
      assert.equal(xssAlerted, false, "No XSS alert should have fired on KB page");
    });

    await step("viewer can read KB without write controls and cannot access tickets page", async () => {
      const viewerCtx = await contextFor(browser, process.env.VIEWER_TOKEN);
      const vpage = await viewerCtx.newPage();

      await vpage.goto(`${BASE}/support/${PROJECT_SLUG}`);
      await vpage.getByTestId("support-nav-kb").waitFor();
      assert.equal(await vpage.getByTestId("support-nav-tickets").count(), 0);

      await vpage.goto(`${BASE}/support/${PROJECT_SLUG}/kb`);
      await vpage.getByTestId("kb-doc-row-xss-guide-r1").waitFor();
      assert.equal(await vpage.getByTestId("kb-create-form").count(), 0);
      assert.equal(await vpage.locator('[data-testid^="kb-approve-"]').count(), 0);
      assert.equal(await vpage.locator('[data-testid^="kb-archive-"]').count(), 0);

      await vpage.goto(`${BASE}/support/${PROJECT_SLUG}/tickets`);
      await vpage.getByTestId("tickets-forbidden-message").waitFor();
      assert.equal(await vpage.locator("main table").count(), 0);
    });

    await step("UAT-09-30: unassigned project_member is denied access to ticket detail page", async () => {
      const pmCtx = await contextFor(browser, process.env.PM_TOKEN);
      const pmPage = await pmCtx.newPage();
      const res = await pmPage.goto(`${BASE}/support/${PROJECT_SLUG}/tickets/${createdTicketId}`);
      if (res.status() !== 404) {
        await pmPage.getByTestId("tickets-forbidden-message").waitFor();
      }
      assert.equal(await pmPage.getByTestId("ticket-status-feedback-panel").count(), 0);
    });

    await step("org_admin views ticket list & detail with truncated identity refs and plain-text evidence", async () => {
      await adminPage.goto(`${BASE}/support/${PROJECT_SLUG}/tickets`);
      await assertBasicA11y(adminPage, `/support/${PROJECT_SLUG}/tickets`);

      const ticketRow = adminPage.getByTestId(`ticket-row-${createdTicketId}`);
      await ticketRow.waitFor();
      assert.match(await ticketRow.innerText(), /Lỗi \(bug\)/);
      assert.match(await ticketRow.innerText(), /1\.0\.0/);

      const listSlaBadge = adminPage.getByTestId(`ticket-sla-badge-${createdTicketId}`);
      await listSlaBadge.waitFor();
      assert.match(await listSlaBadge.innerText(), /Chưa có SEV nên chưa tính SLA/);

      const listHtml = await adminPage.content();
      assert.equal(listHtml.includes(FULL_TENANT_HASH), false, "list HTML must not expose full tenant_hash");
      assert.equal(listHtml.includes(FULL_END_USER_REF), false, "list HTML must not expose full end_user_ref");

      await adminPage.getByTestId(`ticket-link-${createdTicketId}`).click();
      await adminPage.waitForURL(`${BASE}/support/${PROJECT_SLUG}/tickets/${createdTicketId}`);
      await assertBasicA11y(adminPage, `/support/${PROJECT_SLUG}/tickets/${createdTicketId}`);

      await adminPage.getByTestId("ticket-pii-note").waitFor();
      const detailSlaBadge = adminPage.getByTestId("ticket-sla-badge");
      await detailSlaBadge.waitFor();
      assert.match(await detailSlaBadge.innerText(), /Chưa có SEV nên chưa tính SLA/);
      assert.equal((await adminPage.getByTestId("ticket-tenant-short").innerText()).trim(), "a1b2c3d4…");
      assert.equal((await adminPage.getByTestId("ticket-end-user-short").innerText()).trim(), "usr_e2e_…");

      const descText = await adminPage.getByTestId("ticket-description").innerText();
      assert.ok(descText.includes("<script>alert(2)</script>"));
      const evidenceText = await adminPage.getByTestId("ticket-evidence").innerText();
      assert.ok(evidenceText.includes("<img src=x onerror=alert(1)>"));
      assert.equal(await adminPage.getByTestId("ticket-evidence").locator("img").count(), 0);

      const detailHtml = await adminPage.content();
      assert.equal(detailHtml.includes(FULL_TENANT_HASH), false, "detail HTML must not expose full tenant_hash");
      assert.equal(detailHtml.includes(FULL_END_USER_REF), false, "detail HTML must not expose full end_user_ref");
      assert.equal(
        await adminPage.getByTestId("support-answer-section").count(),
        0,
        "support answer suggestion block must be hidden when SUPPORT_ANSWER_ENABLED is off",
      );
      assert.equal(xssAlerted, false, "No XSS alert should have fired on tickets pages");
    });

    await step("P8-10B: status feedback panel shows draft disclaimer, switches to en, has no Send button, never fixed, and API rejects invalid locale with 400", async () => {
      await adminPage.goto(`${BASE}/support/${PROJECT_SLUG}/tickets/${createdTicketId}`);
      const panel = adminPage.getByTestId("ticket-status-feedback-panel");
      await panel.waitFor();
      await panel.getByRole("heading", { name: "Bản nháp phản hồi cho người dùng" }).waitFor();

      const disclaimer = await panel.getByTestId("status-feedback-disclaimer").innerText();
      assert.ok(
        disclaimer.includes("Bản nháp — cần người kiểm tra trước khi gửi"),
        `Unexpected disclaimer: ${disclaimer}`,
      );

      const viKind = (await panel.locator("code").first().innerText()).trim();
      assert.notEqual(viKind, "fixed", "status feedback messageKind must never be fixed");
      const viSubject = (await panel.getByTestId("status-feedback-subject").innerText()).trim();
      const viBody = (await panel.getByTestId("status-feedback-body").innerText()).trim();
      assert.ok(viSubject.length > 0, "Vietnamese subject should not be empty");
      assert.ok(viBody.length > 0, "Vietnamese body should not be empty");

      // P8-10C: the only "Gửi…" button allowed is the human-confirmed "Gửi vào widget" (no email/Zalo send).
      assert.equal(
        await panel.getByRole("button", { name: /^Gửi/i }).count(),
        await panel.getByTestId("status-feedback-publish-btn").count(),
      );
      assert.equal(await panel.getByRole("button", { name: /^Send/i }).count(), 0);
      assert.equal(await adminPage.getByRole("button", { name: /^Gửi$/i }).count(), 0);

      await panel.getByTestId("status-feedback-locale-select").selectOption("en");
      await adminPage.waitForFunction(
        (prevBody) => {
          const el = globalThis.document.querySelector('[data-testid="status-feedback-body"]');
          return Boolean(el && el.textContent && el.textContent.trim() !== prevBody);
        },
        viBody,
      );
      assert.equal(await panel.getByTestId("status-feedback-error").count(), 0);

      const enKind = (await panel.locator("code").first().innerText()).trim();
      assert.notEqual(enKind, "fixed", "status feedback messageKind after locale switch must never be fixed");
      const enSubject = (await panel.getByTestId("status-feedback-subject").innerText()).trim();
      const enBody = (await panel.getByTestId("status-feedback-body").innerText()).trim();
      assert.ok(enSubject.length > 0, "English subject should not be empty");
      assert.ok(enBody.length > 0, "English body should not be empty");
      assert.notEqual(enSubject, viSubject, "Subject should change when switching locale to en");
      assert.notEqual(enBody, viBody, "Body should change when switching locale to en");

      // UAT-09-28: click "Sao chép" and verify copied status + clipboard content
      await panel.getByTestId("status-feedback-copy-btn").click();
      const copiedEl = panel.getByTestId("status-feedback-copied");
      await copiedEl.waitFor();
      assert.equal((await copiedEl.innerText()).trim(), "Đã sao chép vào bộ nhớ tạm.");
      const clipboardText = await adminPage.evaluate(() => globalThis.navigator.clipboard.readText());
      assert.ok(clipboardText.trim().length > 0, "Clipboard text should not be empty");
      assert.ok(clipboardText.includes(enSubject), "Clipboard text should include English subject");
      assert.ok(clipboardText.includes(enBody), "Clipboard text should include English body");

      const badLocaleRes = await fetch(
        `${BASE}/api/support/products/${encodeURIComponent(createdProductId)}/tickets/${encodeURIComponent(createdTicketId)}/status-feedback?locale=xx`,
        {
          headers: {
            cookie: `${COOKIE}=${process.env.ADMIN_TOKEN}`,
          },
        },
      );
      assert.equal(badLocaleRes.status, 400, `Expected 400 for locale=xx, got ${badLocaleRes.status}`);
    });

    await step("first Tab on KB page focuses skip link", async () => {
      await adminPage.goto(`${BASE}/support/${PROJECT_SLUG}/kb`);
      await adminPage.locator("h1").waitFor();
      await adminPage.keyboard.press("Tab");
      const activeHref = await adminPage.evaluate(() =>
        globalThis.document.activeElement?.getAttribute("href"),
      );
      assert.equal(activeHref, "#main-content", "First Tab must focus skip link");
    });

    await step("unknown ticket and unknown product return a real HTTP 404 (no streaming 200)", async () => {
      const missingTicket = await adminPage.goto(
        `${BASE}/support/${PROJECT_SLUG}/tickets/00000000-0000-4000-8000-000000000000`,
      );
      assert.equal(missingTicket.status(), 404);
      const missingKb = await adminPage.goto(`${BASE}/support/no-such-product-e2e/kb`);
      assert.equal(missingKb.status(), 404);
    });

    await step("P8-07C: org_admin marks and unmarks duplicate ticket link; viewer and project_member cannot see duplicate actions", async () => {
      const dupTicketId = await createFakeSupportTicket({
        publishableKeyId,
        kind: "bug",
        title: "Lỗi màn hình <script>alert(1)</script> báo cáo",
        description: "Test User 01 gặp lỗi <script>alert(2)</script> khi mở báo cáo.",
        evidence: {
          page: "/reports",
          payload: "Test User 01 duplicate candidate",
        },
      });

      await adminPage.goto(`${BASE}/support/${PROJECT_SLUG}/tickets/${dupTicketId}`);
      await adminPage.getByTestId("suggestions-duplicates").waitFor();

      const markBtn = adminPage.getByTestId(`duplicate-mark-btn-${createdTicketId}`);
      const hadCandidate = (await markBtn.count()) > 0;
      if (hadCandidate) {
        await markBtn.click();
        const confirmBox = adminPage.getByTestId("duplicate-confirm-box");
        await confirmBox.waitFor();
        assert.ok((await confirmBox.innerText()).includes(`#${createdTicketId}`));
        await adminPage.getByTestId("duplicate-confirm-submit").click();
      } else {
        const putRes = await fetch(
          `${BASE}/api/support/products/${encodeURIComponent(createdProductId)}/tickets/${encodeURIComponent(dupTicketId)}/duplicate-of`,
          {
            method: "PUT",
            headers: {
              "content-type": "application/json",
              origin: BASE,
              cookie: `${COOKIE}=${process.env.ADMIN_TOKEN}`,
            },
            body: JSON.stringify({ duplicateOfTicketId: createdTicketId }),
          },
        );
        assert.equal(putRes.status, 200, `fallback PUT duplicate-of: ${putRes.status}`);
        await adminPage.reload();
      }

      const dupBanner = adminPage.getByTestId("duplicate-of-current");
      await dupBanner.waitFor();
      const dupText = await dupBanner.innerText();
      assert.ok(dupText.includes("Trùng với ticket"), `Expected duplicate banner text, got: ${dupText}`);
      assert.ok(dupText.includes(`#${createdTicketId}`), `Expected target ticket id in banner: ${dupText}`);

      await adminPage.getByTestId("duplicate-unlink-btn").click();
      await adminPage.getByTestId("duplicate-confirm-box").waitFor();
      await adminPage.getByTestId("duplicate-confirm-submit").click();

      await dupBanner.waitFor({ state: "detached" });
      assert.equal(await dupBanner.count(), 0);
      if (hadCandidate) {
        await markBtn.waitFor();
      }
      assert.equal(xssAlerted, false, "No XSS alert should have fired on duplicate link flow");

      for (const token of [process.env.VIEWER_TOKEN, process.env.PM_TOKEN]) {
        const ctx = await contextFor(browser, token);
        try {
          const p = await ctx.newPage();
          const res = await p.goto(`${BASE}/support/${PROJECT_SLUG}/tickets/${dupTicketId}`);
          if (res.status() !== 403 && res.status() !== 404) {
            await p.getByTestId("tickets-forbidden-message").waitFor();
          }
          assert.equal(await p.getByTestId("suggestions-duplicates").count(), 0);
          assert.equal(await p.locator('[data-testid^="duplicate-mark-btn-"]').count(), 0);
          assert.equal(await p.getByTestId("duplicate-unlink-btn").count(), 0);
        } finally {
          await ctx.close();
        }
      }
    });

    await step("P9-06B: KB edit proposal creation, untrusted frame, four-eyes self-review block, and viewer/project_member access denial", async () => {
      const submitProposalViaTicketUi = async (page, kind, excerptText) => {
        await page.goto(`${BASE}/support/${PROJECT_SLUG}/tickets/${createdTicketId}`);
        await page.getByTestId("propose-kb-edit-toggle").click();
        await page.getByTestId("propose-kb-edit-form").waitFor();
        await page.getByTestId("propose-kb-edit-kind-select").selectOption(kind);
        await page.getByTestId("propose-kb-edit-excerpt").fill(excerptText);
        await page.getByTestId("propose-kb-edit-submit").click();
        const successBanner = page.getByTestId("propose-kb-edit-success");
        await successBanner.waitFor();
        return (await successBanner.locator("code").innerText()).trim();
      };

      // 1) Maintainer (if token provided) creates proposal from ticket, org_admin approves it
      if (process.env.MAINT_TOKEN) {
        const maintCtx = await contextFor(browser, process.env.MAINT_TOKEN);
        try {
          const maintPage = await maintCtx.newPage();
          const maintProposalId = await submitProposalViaTicketUi(
            maintPage,
            "missing_step",
            "Test User 01 phanhoi-e2e-p906b: thiếu bước kiểm tra <script>alert(3)</script>.",
          );

          await maintPage.goto(`${BASE}/support/${PROJECT_SLUG}/kb/proposals`);
          await maintPage.getByTestId(`proposal-card-${maintProposalId}`).waitFor();
          const maintBox = maintPage.getByTestId(`proposal-untrusted-box-${maintProposalId}`);
          await maintBox.waitFor();
          const maintBoxText = await maintBox.innerText();
          assert.ok(maintBoxText.includes("Phản hồi chưa kiểm chứng"));
          assert.ok(maintBoxText.includes("phanhoi-e2e-p906b"));
          assert.equal(await maintBox.locator("script").count(), 0);
          assert.equal(await maintPage.getByTestId(`proposal-actions-${maintProposalId}`).count(), 0);

          // Different user (org_admin) reviews and approves maintainer's proposal
          await adminPage.goto(`${BASE}/support/${PROJECT_SLUG}/kb/proposals`);
          await assertBasicA11y(adminPage, `/support/${PROJECT_SLUG}/kb/proposals`);
          await adminPage.getByTestId(`proposal-approve-btn-${maintProposalId}`).click();
          await adminPage.getByTestId(`proposal-confirm-box-${maintProposalId}`).waitFor();
          await adminPage.getByTestId(`proposal-confirm-submit-${maintProposalId}`).click();
          await adminPage.waitForFunction(
            (id) => {
              const el = globalThis.document.querySelector(`[data-testid="proposal-status-${id}"]`);
              return Boolean(el && el.textContent && el.textContent.includes("Đã duyệt"));
            },
            maintProposalId,
          );
        } finally {
          await maintCtx.close();
        }
      }

      // 2) Four-eyes: org_admin creates proposal, sees locked approve/reject with reason, and API returns 403 self_review_forbidden
      const selfProposalId = await submitProposalViaTicketUi(
        adminPage,
        "unclear",
        "Test User 01 self-review-e2e-p906b: mô tả chưa rõ <script>alert(4)</script>.",
      );

      await adminPage.goto(`${BASE}/support/${PROJECT_SLUG}/kb/proposals`);
      await assertBasicA11y(adminPage, `/support/${PROJECT_SLUG}/kb/proposals`);
      await adminPage.getByTestId(`proposal-card-${selfProposalId}`).waitFor();

      const selfBox = adminPage.getByTestId(`proposal-untrusted-box-${selfProposalId}`);
      await selfBox.waitFor();
      const selfBoxText = await selfBox.innerText();
      assert.ok(selfBoxText.includes("Phản hồi chưa kiểm chứng"));
      assert.ok(selfBoxText.includes("self-review-e2e-p906b"));
      assert.equal(await selfBox.locator("script").count(), 0);

      const reasonText = await adminPage
        .getByTestId(`proposal-self-review-reason-${selfProposalId}`)
        .innerText();
      assert.ok(
        reasonText.includes("nguyên tắc bốn mắt") || reasonText.includes("Không thể tự duyệt"),
        `Unexpected self-review reason: ${reasonText}`,
      );
      assert.equal(
        await adminPage.getByTestId(`proposal-approve-btn-${selfProposalId}`).isDisabled(),
        true,
        "Self-created proposal approve button must be disabled",
      );
      assert.equal(
        await adminPage.getByTestId(`proposal-reject-btn-${selfProposalId}`).isDisabled(),
        true,
        "Self-created proposal reject button must be disabled",
      );

      const selfApproveRes = await fetch(
        `${BASE}/api/support/products/${encodeURIComponent(createdProductId)}/kb/proposals/${encodeURIComponent(selfProposalId)}/approve`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: BASE,
            cookie: `${COOKIE}=${process.env.ADMIN_TOKEN}`,
          },
          body: JSON.stringify({}),
        },
      );
      assert.equal(selfApproveRes.status, 403, `Expected 403 on self-approve, got ${selfApproveRes.status}`);
      const selfApproveBody = await selfApproveRes.json();
      assert.equal(
        selfApproveBody.code || selfApproveBody.message,
        "self_review_forbidden",
        `Expected self_review_forbidden, got ${JSON.stringify(selfApproveBody)}`,
      );

      if (process.env.ADMIN_TOKEN_2) {
        const res2 = await fetch(
          `${BASE}/api/support/products/${encodeURIComponent(createdProductId)}/kb/proposals/${encodeURIComponent(selfProposalId)}/approve`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              origin: BASE,
              cookie: `${COOKIE}=${process.env.ADMIN_TOKEN_2}`,
            },
            body: JSON.stringify({}),
          },
        );
        assert.equal(res2.status, 200, `Second org_admin approve failed: ${res2.status}`);
      }
      assert.equal(xssAlerted, false, "No XSS alert should have fired on KB proposals pages");

      // 3) Viewer and project_member are blocked from /support/[slug]/kb/proposals (UI & API)
      for (const token of [process.env.VIEWER_TOKEN, process.env.PM_TOKEN]) {
        const ctx = await contextFor(browser, token);
        try {
          const p = await ctx.newPage();
          const res = await p.goto(`${BASE}/support/${PROJECT_SLUG}/kb/proposals`);
          if (res.status() !== 403 && res.status() !== 404) {
            await p.getByTestId("kb-proposals-forbidden").waitFor();
          }
          assert.equal(await p.locator('[data-testid^="proposal-card-"]').count(), 0);
          assert.equal(await p.locator('[data-testid^="proposal-approve-btn-"]').count(), 0);

          const apiRes = await fetch(
            `${BASE}/api/support/products/${encodeURIComponent(createdProductId)}/kb/proposals`,
            {
              headers: { cookie: `${COOKIE}=${token}` },
            },
          );
          assert.equal(apiRes.status, 403, `Expected 403 for viewer/pm on GET kb/proposals, got ${apiRes.status}`);
        } finally {
          await ctx.close();
        }
      }
    });

    await step("TICKET-STATUS-1: org_admin closes ticket via ConfirmDialog and reopens it; viewer/pm denied", async () => {
      await adminPage.goto(`${BASE}/support/${PROJECT_SLUG}/tickets/${createdTicketId}`);
      const statusSection = adminPage.getByTestId("ticket-status-section");
      await statusSection.waitFor();

      await statusSection
        .getByTestId("ticket-status-reason")
        .fill("Đóng ticket giả lập sau khi đã kiểm tra.");
      await statusSection.getByTestId("ticket-status-btn-closed").click();

      const closeDialog = adminPage.getByRole("dialog");
      await closeDialog.waitFor();
      const dialogText = await closeDialog.innerText();
      assert.ok(
        dialogText.includes(
          "Ticket đã đóng sẽ bị xoá sau thời hạn lưu trữ nếu job xoá dữ liệu được bật. Có thể mở lại trước đó.",
        ),
        `Unexpected close dialog message: ${dialogText}`,
      );
      await closeDialog.getByRole("button", { name: "Xác nhận đóng" }).click();

      await adminPage.waitForFunction(() => {
        const el = globalThis.document.querySelector('[data-testid="ticket-status-badge"]');
        return Boolean(el && el.textContent && el.textContent.includes("Đã đóng"));
      });

      await statusSection
        .getByTestId("ticket-status-reason")
        .fill("Mở lại ticket giả lập để kiểm tra lại.");
      await statusSection.getByTestId("ticket-status-btn-open").click();

      await adminPage.waitForFunction(() => {
        const el = globalThis.document.querySelector('[data-testid="ticket-status-badge"]');
        return Boolean(el && el.textContent && el.textContent.includes("Mở (open)"));
      });

      for (const token of [process.env.VIEWER_TOKEN, process.env.PM_TOKEN]) {
        const statusRes = await fetch(
          `${BASE}/api/support/products/${encodeURIComponent(createdProductId)}/tickets/${encodeURIComponent(createdTicketId)}/status`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              origin: BASE,
              cookie: `${COOKIE}=${token}`,
            },
            body: JSON.stringify({
              from: "open",
              to: "closed",
              reason: "Không đủ quyền đóng ticket",
            }),
          },
        );
        assert.equal(statusRes.status, 403, `Expected 403 for viewer/pm on POST status, got ${statusRes.status}`);
      }
    });

    await step("TICKET-HOTFIX-1: ticket hotfix section shows policy note, validates input, and denies viewer/pm on hotfix API", async () => {
      await adminPage.goto(`${BASE}/support/${PROJECT_SLUG}/tickets/${createdTicketId}`);
      const hfSection = adminPage.getByTestId("ticket-hotfix-section");
      await hfSection.waitFor();
      const hfText = await hfSection.innerText();
      assert.ok(
        hfText.includes("Hotfix do operator mở bằng CLI; gắn ticket không mở và không duyệt hotfix."),
        `Missing hotfix policy note: ${hfText}`,
      );
      await hfSection.getByTestId("ticket-hotfix-input").fill("INC-20261231-999");
      await hfSection.getByTestId("ticket-hotfix-link-btn").click();
      await hfSection.getByTestId("ticket-hotfix-error").waitFor();

      for (const token of [process.env.VIEWER_TOKEN, process.env.PM_TOKEN]) {
        const hfRes = await fetch(
          `${BASE}/api/support/products/${encodeURIComponent(createdProductId)}/tickets/${encodeURIComponent(createdTicketId)}/hotfix`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              origin: BASE,
              cookie: `${COOKIE}=${token}`,
            },
            body: JSON.stringify({ incident_id: "INC-20261231-999" }),
          },
        );
        assert.equal(hfRes.status, 403, `Expected 403 for viewer/pm on POST hotfix, got ${hfRes.status}`);
      }
    });

    await step("TICKET-FIXED-1: fix verification section shows empty-deploy message, records not_fixed, reloads draft, and denies viewer/pm", async () => {
      await adminPage.goto(`${BASE}/support/${PROJECT_SLUG}/tickets/${createdTicketId}`);
      const fvSection = adminPage.getByTestId("ticket-fix-verification-section");
      await fvSection.waitFor();
      const noEligibleMsg = await fvSection.getByTestId("fix-verification-no-eligible-releases").innerText();
      assert.ok(
        noEligibleMsg.includes("Chưa có bản ghi deploy cho phiên bản nào của môi trường này."),
        `Unexpected empty release explanation: ${noEligibleMsg}`,
      );
      assert.equal(await fvSection.getByTestId("fix-verification-confirm-btn").count(), 0);

      await fvSection
        .getByTestId("fix-verification-reason-input")
        .fill("Kiểm tra giả lập: chưa có bản deploy hợp lệ.");
      await fvSection.getByTestId("fix-verification-reject-btn").click();
      await fvSection.getByTestId("fix-verification-saved").waitFor();
      const badgeText = await fvSection.getByTestId("fix-verification-status-badge").innerText();
      assert.ok(badgeText.includes("Chưa sửa xong"), `Unexpected badge text: ${badgeText}`);

      const feedbackPanel = adminPage.getByTestId("ticket-status-feedback-panel");
      const kindAfter = (await feedbackPanel.locator("code").first().innerText()).trim();
      assert.notEqual(kindAfter, "fixed", "status feedback must remain non-fixed without deployment evidence");

      for (const token of [process.env.VIEWER_TOKEN, process.env.PM_TOKEN]) {
        const getFv = await fetch(
          `${BASE}/api/support/products/${encodeURIComponent(createdProductId)}/tickets/${encodeURIComponent(createdTicketId)}/fix-verification`,
          { headers: { cookie: `${COOKIE}=${token}` } },
        );
        assert.equal(getFv.status, 403, `Expected 403 for viewer/pm on GET fix-verification, got ${getFv.status}`);
        const postFv = await fetch(
          `${BASE}/api/support/products/${encodeURIComponent(createdProductId)}/tickets/${encodeURIComponent(createdTicketId)}/fix-verification`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              origin: BASE,
              cookie: `${COOKIE}=${token}`,
            },
            body: JSON.stringify({ outcome: "not_fixed" }),
          },
        );
        assert.equal(postFv.status, 403, `Expected 403 for viewer/pm on POST fix-verification, got ${postFv.status}`);
      }
    });
  } finally {
    await browser.close();
  }

  console.log(results.join("\n"));
  const failed = results.filter((r) => r.startsWith("FAIL")).length;
  console.log(`---\npassed=${results.length - failed} failed=${failed}`);
  process.exit(failed ? 1 : 0);
})();
