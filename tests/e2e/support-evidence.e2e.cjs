/**
 * P8-06E / QA-E2E-015 & P8-06D / QA-E2E-018 — Browser E2E for Support Evidence Connector UI (Sentry & PostHog):
 * - org_admin opens /support/<project-slug>, sees "Connector Sentry" section, saves config with
 *   fake secret_ref (env:AIDEV_SECRET_SUPPORT_E2E_SENTRY), api_base_url https://sentry.io, and
 *   numeric fake project ref; after reload, secret_ref displays accurately and no token input exists;
 * - viewer and maintainer can view /support/<project-slug> (read-only) without edit form/submit,
 *   and direct PUT to connector config API returns 403;
 * - ticket detail page shows "Bằng chứng ngoài"; "Lấy bằng chứng" button and "Gắn link PostHog" form
 *   appear only when caller has permission (support_ticket:read + task:write) AND ticket has
 *   evidence_consent=true; NEVER clicks "Lấy bằng chứng" (would trigger real outbound call to sentry.io);
 * - org_admin and maintainer can attach a fake PostHog replay link (https://us.posthog.com/...) with
 *   session id, see a `linked` row with provider `posthog` and `rel="noopener noreferrer"`; invalid
 *   host or `http://` URLs are rejected with a Vietnamese error and nothing is added;
 * - viewer does not see the PostHog form; ticket without consent shows consent message and no form;
 * - cross-org user (org-test-b) opening /support/<project-slug> or ticket detail gets 404 and sees
 *   no org-test-a connector/ticket data.
 *
 * Fake data only. See tests/e2e/README.md.
 */
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { createHash, createHmac, randomBytes } = require("node:crypto");
const { execFileSync } = require("node:child_process");

const BASE = process.env.BASE_URL;
const COOKIE = "__Host-cc_session";
const FAKE_SECRET = process.env.AIDEV_SECRET_SUPPORT_E2E;
const PROJECT_SLUG = `ev-e2e-${Date.now().toString(36)}`;
const PRODUCT_SLUG = `ev-app-${Date.now().toString(36)}`;
const HOST_ORIGIN = "https://support-evidence-host.example.com";
const FAKE_SENTRY_SECRET_REF = "env:AIDEV_SECRET_SUPPORT_E2E_SENTRY";
const FAKE_SENTRY_ORG_SLUG = "e2e-sentry-org";
const FAKE_SENTRY_PROJECT_REF = "4500000000000001";
const SENTRY_API_BASE_URL = "https://sentry.io";
const FAKE_POSTHOG_SESSION_ID = "fake-session-01";
const FAKE_POSTHOG_REPLAY_URL = `https://us.posthog.com/project/1/replay/${FAKE_POSTHOG_SESSION_ID}`;
const FORBIDDEN_OUTBOUND_HOSTS = [
  "sentry.io",
  "us.posthog.com",
  "eu.posthog.com",
  "evil.example.com",
];

function signIdentityToken(payload, secret) {
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sigB64 = createHmac("sha256", secret).update(payloadB64, "utf8").digest("base64url");
  return `${payloadB64}.${sigB64}`;
}

async function createFakeSupportTicket({ publishableKeyId, title, description, evidenceConsent, evidence }) {
  const now = Math.floor(Date.now() / 1000);
  const identityToken = signIdentityToken(
    {
      v: 1,
      product: PRODUCT_SLUG,
      env: "staging",
      sub: "usr_e2e_evidence_900000001",
      tenant: "b1c2d3e4" + "f".repeat(56),
      iat: now - 10,
      exp: now + 300,
      nonce: `e2e_ev_${randomBytes(12).toString("hex")}`,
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

  const payload = {
    kind: "bug",
    title,
    description,
    evidence_consent: evidenceConsent,
    ...(evidence !== undefined ? { evidence } : {}),
  };

  const tkRes = await fetch(`${BASE}/api/support/embed/tickets`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${hsData.conversation_token}`,
    },
    body: JSON.stringify(payload),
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

function createOtherOrgUserSession() {
  const dbUrl = process.env.DATABASE_URL;
  assert.ok(dbUrl, "DATABASE_URL is required");
  const token = randomBytes(32).toString("base64url");
  const hash = createHash("sha256").update(token).digest("hex");
  const githubUserId = 900000095;

  const sql = `
    INSERT INTO users (github_user_id, github_login)
    VALUES (${githubUserId}, 'test-user-org-b-evidence')
    ON CONFLICT (github_user_id) DO NOTHING;

    INSERT INTO user_allowlist (github_user_id, note)
    VALUES (${githubUserId}, 'e2e cross-org evidence user')
    ON CONFLICT (github_user_id) DO NOTHING;

    INSERT INTO roles (org_id, key, name)
    SELECT o.id, 'org_admin', 'org_admin' FROM orgs o WHERE o.slug = 'org-test-b'
    ON CONFLICT (org_id, key) DO NOTHING;

    INSERT INTO role_bindings (org_id, user_id, role_id)
    SELECT o.id, u.id, r.id
      FROM orgs o
      JOIN roles r ON r.org_id = o.id AND r.key = 'org_admin'
      JOIN users u ON u.github_user_id = ${githubUserId}
     WHERE o.slug = 'org-test-b'
    ON CONFLICT DO NOTHING;

    INSERT INTO sessions (user_id, token_hash, expires_at, active_org_id)
    SELECT u.id, decode('${hash}', 'hex'), now() + interval '1 hour', o.id
      FROM users u
      CROSS JOIN orgs o
     WHERE u.github_user_id = ${githubUserId}
       AND o.slug = 'org-test-b';
  `;
  execFileSync("psql", ["-w", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-d", dbUrl, "-c", sql]);
  return token;
}

function attachOutboundGuard(page, forbiddenHosts, violations) {
  page.on("request", (req) => {
    try {
      const hostname = new URL(req.url()).hostname;
      if (forbiddenHosts.includes(hostname)) {
        violations.push(`Unexpected outbound browser request to ${req.url()}`);
      }
    } catch {
      // Ignore non-HTTP URLs
    }
  });
}

(async () => {
  assert.ok(BASE, "BASE_URL is required");
  assert.ok(FAKE_SECRET, "AIDEV_SECRET_SUPPORT_E2E is required");

  const browser = await chromium.launch();
  const results = [];
  const outboundViolations = [];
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

  let productId = "";
  let envId = "";
  let publishableKeyId = "";
  let consentTicketId = "";
  let noConsentTicketId = "";

  try {
    const adminCtx = await contextFor(browser, process.env.ADMIN_TOKEN);
    const adminPage = await adminCtx.newPage();
    attachOutboundGuard(adminPage, FORBIDDEN_OUTBOUND_HOSTS, outboundViolations);

    await step("seed fake project, support product, staging env, release, and 2 tickets (with/without consent)", async () => {
      const headers = {
        "content-type": "application/json",
        origin: BASE,
        cookie: `${COOKIE}=${process.env.ADMIN_TOKEN}`,
      };

      const projRes = await fetch(`${BASE}/api/projects`, {
        method: "POST",
        headers,
        body: JSON.stringify({ slug: PROJECT_SLUG, name: "Evidence Connector E2E Project" }),
      });
      assert.equal(projRes.status, 201, `create project: ${projRes.status}`);

      const prodRes = await fetch(`${BASE}/api/projects/${PROJECT_SLUG}/support-product`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          product_slug: PRODUCT_SLUG,
          display_name: "Evidence Connector E2E Product",
          status: "active",
        }),
      });
      assert.equal(prodRes.status, 201, `create support product: ${prodRes.status}`);
      const prodData = await prodRes.json();
      productId = prodData.id;
      assert.ok(productId, "product id must be returned");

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
      envId = envData.id;
      publishableKeyId = envData.publishable_key_id;
      assert.ok(envId, "env id must be returned");
      assert.match(publishableKeyId, /^pk_stg_/);

      const relRes = await fetch(
        `${BASE}/api/projects/${PROJECT_SLUG}/support-product/environments/staging/releases`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            release_version: "1.0.0",
            target_sha: "3".repeat(40),
            release_manifest_digest: `sha256:${"c".repeat(64)}`,
            deployed_at: "2026-12-20T01:00:00.000Z",
          }),
        },
      );
      assert.equal(relRes.status, 201, `create release: ${relRes.status}`);

      consentTicketId = await createFakeSupportTicket({
        publishableKeyId,
        title: "Ticket có consent E2E",
        description: "Test User 01 gặp lỗi khi mở trang báo cáo.",
        evidenceConsent: true,
        evidence: {
          page: "/reports",
          sentry_event_id: "0123456789abcdef0123456789abcdef",
        },
      });

      noConsentTicketId = await createFakeSupportTicket({
        publishableKeyId,
        title: "Ticket không consent E2E",
        description: "Test User 01 gửi phản hồi không kèm bằng chứng.",
        evidenceConsent: false,
      });
    });

    await step("org_admin configures Connector Sentry on /support/<slug>, reloads, sees ref and no token input", async () => {
      await adminPage.goto(`${BASE}/support/${PROJECT_SLUG}`);
      const section = adminPage.getByTestId("support-connectors-section");
      await section.waitFor();
      await section.getByRole("heading", { name: "Connector Sentry", exact: true }).waitFor();
      assert.equal(await adminPage.getByTestId("support-sentry-connectors-disabled").count(), 0);
      await adminPage.getByTestId("support-sentry-unconfigured-staging").waitFor();

      const form = adminPage.getByTestId("sentry-connector-form-staging");
      await form.waitFor();
      await form.getByTestId("sentry-connector-enabled-input-staging").check();
      await form.getByTestId("sentry-connector-api-base-url-staging").fill(SENTRY_API_BASE_URL);
      await form.getByTestId("sentry-connector-org-slug-staging").fill(FAKE_SENTRY_ORG_SLUG);
      await form.getByTestId("sentry-connector-project-ref-staging").fill(FAKE_SENTRY_PROJECT_REF);
      await form.getByTestId("sentry-connector-provider-env-staging").fill("staging");
      await form.getByTestId("sentry-connector-secret-ref-input-staging").fill(FAKE_SENTRY_SECRET_REF);
      await form.getByTestId("sentry-connector-submit-staging").click();

      await adminPage.getByTestId("sentry-connector-staging-success").waitFor();
      assert.equal(
        await form.getByTestId("sentry-connector-secret-ref-input-staging").inputValue(),
        "",
        "secret_ref input must clear after save",
      );

      await adminPage.reload();
      await adminPage.getByTestId("support-sentry-connector-staging").waitFor();
      assert.equal(
        (await adminPage.getByTestId("support-sentry-enabled-staging").innerText()).trim(),
        "Đang bật (true)",
      );
      assert.equal(
        (await adminPage.getByTestId("support-sentry-api-base-url-staging").innerText()).trim(),
        SENTRY_API_BASE_URL,
      );
      assert.equal(
        (await adminPage.getByTestId("support-sentry-org-slug-staging").innerText()).trim(),
        FAKE_SENTRY_ORG_SLUG,
      );
      assert.equal(
        (await adminPage.getByTestId("support-sentry-project-ref-staging").innerText()).trim(),
        FAKE_SENTRY_PROJECT_REF,
      );
      assert.equal(
        (await adminPage.getByTestId("support-sentry-provider-env-staging").innerText()).trim(),
        "staging",
      );
      assert.equal(
        (await adminPage.getByTestId("support-sentry-secret-ref-staging").innerText()).trim(),
        FAKE_SENTRY_SECRET_REF,
      );

      // Write-only ref input stays empty; no plaintext token field exists on page.
      assert.equal(
        await adminPage.getByTestId("sentry-connector-secret-ref-input-staging").inputValue(),
        "",
      );
      assert.equal(await adminPage.locator('main input[type="password"]').count(), 0);
      assert.equal(
        await adminPage.locator('main input[name*="token" i]:not([name="read_token_secret_ref"])').count(),
        0,
      );
    });

    await step("viewer and maintainer do not see Connector Sentry edit form and API PUT returns 403", async () => {
      for (const [roleLabel, token] of [
        ["viewer", process.env.VIEWER_TOKEN],
        ["maintainer", process.env.MAINT_TOKEN],
      ]) {
        const ctx = await contextFor(browser, token);
        try {
          const page = await ctx.newPage();
          attachOutboundGuard(page, FORBIDDEN_OUTBOUND_HOSTS, outboundViolations);
          await page.goto(`${BASE}/support/${PROJECT_SLUG}`);
          await page.getByTestId("support-connectors-section").waitFor();
          await page.getByTestId("support-sentry-connector-staging").waitFor();
          assert.equal(
            (await page.getByTestId("support-sentry-secret-ref-staging").innerText()).trim(),
            FAKE_SENTRY_SECRET_REF,
            `${roleLabel} can read connector ref`,
          );
          assert.equal(
            await page.getByTestId("sentry-connector-form-staging").count(),
            0,
            `${roleLabel} must not see Connector Sentry edit form`,
          );
          assert.equal(
            await page.getByTestId("sentry-connector-submit-staging").count(),
            0,
            `${roleLabel} must not see Connector Sentry submit button`,
          );

          const putRes = await fetch(
            `${BASE}/api/support/products/${encodeURIComponent(productId)}/environments/${encodeURIComponent(envId)}/connectors/sentry`,
            {
              method: "PUT",
              headers: {
                "content-type": "application/json",
                origin: BASE,
                cookie: `${COOKIE}=${token}`,
              },
              body: JSON.stringify({
                enabled: true,
                api_base_url: SENTRY_API_BASE_URL,
                provider_org_slug: FAKE_SENTRY_ORG_SLUG,
                provider_project_ref: FAKE_SENTRY_PROJECT_REF,
                read_token_secret_ref: FAKE_SENTRY_SECRET_REF,
              }),
            },
          );
          assert.equal(putRes.status, 403, `${roleLabel} PUT connector config must return 403`);
        } finally {
          await ctx.close();
        }
      }
    });

    await step("ticket detail shows Bằng chứng ngoài; Lấy bằng chứng only when authorized AND consent=true (never clicked)", async () => {
      // Authorized users (org_admin and maintainer: support_ticket:read + task:write)
      for (const [roleLabel, token] of [
        ["org_admin", process.env.ADMIN_TOKEN],
        ["maintainer", process.env.MAINT_TOKEN],
      ]) {
        const ctx = await contextFor(browser, token);
        try {
          const page = await ctx.newPage();
          attachOutboundGuard(page, FORBIDDEN_OUTBOUND_HOSTS, outboundViolations);

          // Consent = true -> section + button visible (DO NOT CLICK)
          await page.goto(`${BASE}/support/${PROJECT_SLUG}/tickets/${consentTicketId}`);
          const evSection = page.getByTestId("ticket-external-evidence-section");
          await evSection.waitFor();
          await evSection.getByRole("heading", { name: "Bằng chứng ngoài", exact: true }).waitFor();
          assert.equal(await page.getByTestId("ticket-external-evidence-disabled").count(), 0);
          const fetchBtn = page.getByTestId("fetch-sentry-evidence-btn");
          await fetchBtn.waitFor();
          assert.equal((await fetchBtn.innerText()).trim(), "Lấy bằng chứng");
          assert.equal(await fetchBtn.isDisabled(), false, `${roleLabel} fetch button should be enabled`);
          await page.getByTestId("evidence-links-empty").waitFor();

          // Consent = false -> section visible, button & PostHog form hidden, missing-consent notice visible
          await page.goto(`${BASE}/support/${PROJECT_SLUG}/tickets/${noConsentTicketId}`);
          await page.getByTestId("ticket-external-evidence-section").waitFor();
          assert.equal(
            await page.getByTestId("fetch-sentry-evidence-btn").count(),
            0,
            `${roleLabel} must not see fetch button when evidence_consent is false`,
          );
          assert.equal(
            await page.getByTestId("posthog-evidence-form").count(),
            0,
            `${roleLabel} must not see PostHog form when evidence_consent is false`,
          );
          assert.equal(
            await page.getByTestId("attach-posthog-evidence-btn").count(),
            0,
            `${roleLabel} must not see PostHog submit button when evidence_consent is false`,
          );
          await page.getByTestId("evidence-consent-missing").waitFor();
        } finally {
          await ctx.close();
        }
      }

      // Unauthorized users (viewer and project_member lack support_ticket:read)
      for (const [roleLabel, token] of [
        ["viewer", process.env.VIEWER_TOKEN],
        ["project_member", process.env.PM_TOKEN],
      ]) {
        const ctx = await contextFor(browser, token);
        try {
          const page = await ctx.newPage();
          attachOutboundGuard(page, FORBIDDEN_OUTBOUND_HOSTS, outboundViolations);
          const res = await page.goto(`${BASE}/support/${PROJECT_SLUG}/tickets/${consentTicketId}`);
          if (res.status() !== 403 && res.status() !== 404) {
            await page.getByTestId("tickets-forbidden-message").waitFor();
          }
          assert.equal(
            await page.getByTestId("ticket-external-evidence-section").count(),
            0,
            `${roleLabel} must not see external evidence section`,
          );
          assert.equal(
            await page.getByTestId("fetch-sentry-evidence-btn").count(),
            0,
            `${roleLabel} must not see fetch button`,
          );
          assert.equal(
            await page.getByTestId("posthog-evidence-form").count(),
            0,
            `${roleLabel} must not see PostHog form`,
          );

          const postRes = await fetch(
            `${BASE}/api/support/products/${encodeURIComponent(productId)}/tickets/${encodeURIComponent(consentTicketId)}/evidence-links`,
            {
              method: "POST",
              headers: {
                "content-type": "application/json",
                origin: BASE,
                cookie: `${COOKIE}=${token}`,
              },
              body: JSON.stringify({ provider: "sentry" }),
            },
          );
          assert.equal(postRes.status, 403, `${roleLabel} POST evidence-links must return 403`);
        } finally {
          await ctx.close();
        }
      }
    });

    await step("PostHog replay link form: rejects invalid host and http://, attaches valid link as org_admin and maintainer", async () => {
      // Negative cases as org_admin before any link is attached
      await adminPage.goto(`${BASE}/support/${PROJECT_SLUG}/tickets/${consentTicketId}`);
      const form = adminPage.getByTestId("posthog-evidence-form");
      await form.waitFor();
      await adminPage.getByTestId("evidence-links-empty").waitFor();

      for (const [label, badUrl] of [
        ["disallowed host", "https://evil.example.com/replay/x"],
        ["http scheme", `http://us.posthog.com/project/1/replay/${FAKE_POSTHOG_SESSION_ID}`],
      ]) {
        await form.getByTestId("posthog-external-url-input").fill(badUrl);
        await form.getByTestId("posthog-external-ref-input").fill(FAKE_POSTHOG_SESSION_ID);
        await form.getByTestId("attach-posthog-evidence-btn").click();

        const errEl = adminPage.getByTestId("fetch-evidence-error");
        await errEl.waitFor();
        const errText = (await errEl.innerText()).trim();
        assert.match(
          errText,
          /Link PostHog phải bắt đầu bằng https:\/\/us\.posthog\.com/,
          `${label} should show Vietnamese validation error`,
        );
        assert.equal(
          await adminPage.getByTestId("evidence-links-list").count(),
          0,
          `${label} must not add an evidence link`,
        );
        await adminPage.getByTestId("evidence-links-empty").waitFor();
      }

      // Positive cases: org_admin and maintainer attach valid PostHog replay link
      for (const [roleLabel, token] of [
        ["org_admin", process.env.ADMIN_TOKEN],
        ["maintainer", process.env.MAINT_TOKEN],
      ]) {
        const ctx = await contextFor(browser, token);
        try {
          const page = await ctx.newPage();
          attachOutboundGuard(page, FORBIDDEN_OUTBOUND_HOSTS, outboundViolations);
          await page.goto(`${BASE}/support/${PROJECT_SLUG}/tickets/${consentTicketId}`);
          const roleForm = page.getByTestId("posthog-evidence-form");
          await roleForm.waitFor();

          await roleForm.getByTestId("posthog-external-url-input").fill(FAKE_POSTHOG_REPLAY_URL);
          await roleForm.getByTestId("posthog-external-ref-input").fill(FAKE_POSTHOG_SESSION_ID);
          await roleForm.getByTestId("attach-posthog-evidence-btn").click();

          const list = page.getByTestId("evidence-links-list");
          await list.waitFor();
          assert.equal(await page.getByTestId("fetch-evidence-error").count(), 0);

          const posthogRow = list
            .locator('article[data-testid^="evidence-link-"]')
            .filter({ has: page.locator('code[data-testid^="evidence-link-provider-"]', { hasText: "posthog" }) });
          await posthogRow.waitFor();
          assert.equal(
            (await posthogRow.locator('code[data-testid^="evidence-link-ref-"]').innerText()).trim(),
            FAKE_POSTHOG_SESSION_ID,
            `${roleLabel}: session id must match`,
          );
          assert.equal(
            (await posthogRow.locator('span[data-testid^="evidence-link-status-"]').innerText()).trim(),
            "Đã liên kết (linked)",
            `${roleLabel}: status must be linked`,
          );

          const anchor = posthogRow.locator('a[data-testid^="evidence-link-url-"]');
          await anchor.waitFor();
          assert.equal(await anchor.getAttribute("href"), FAKE_POSTHOG_REPLAY_URL);
          assert.equal(await anchor.getAttribute("rel"), "noopener noreferrer");
          assert.equal(await anchor.getAttribute("target"), "_blank");

          await page.reload();
          const listAfterReload = page.getByTestId("evidence-links-list");
          await listAfterReload.waitFor();
          const rowAfterReload = listAfterReload
            .locator('article[data-testid^="evidence-link-"]')
            .filter({ has: page.locator('code[data-testid^="evidence-link-provider-"]', { hasText: "posthog" }) });
          await rowAfterReload.waitFor();
          assert.equal(
            await rowAfterReload.locator('a[data-testid^="evidence-link-url-"]').getAttribute("rel"),
            "noopener noreferrer",
          );
        } finally {
          await ctx.close();
        }
      }
    });

    await step("cross-org user (org-test-b) receives 404 and sees no org-test-a connector or ticket data", async () => {
      const orgBToken = createOtherOrgUserSession();
      const orgBCtx = await contextFor(browser, orgBToken);
      try {
        const orgBPage = await orgBCtx.newPage();
        attachOutboundGuard(orgBPage, FORBIDDEN_OUTBOUND_HOSTS, outboundViolations);

        const detailRes = await orgBPage.goto(`${BASE}/support/${PROJECT_SLUG}`);
        assert.equal(detailRes.status(), 404, "Cross-org /support/<slug> must return 404");
        assert.equal(await orgBPage.getByTestId("support-connectors-section").count(), 0);
        const detailHtml = await orgBPage.content();
        assert.equal(detailHtml.includes(FAKE_SENTRY_SECRET_REF), false);
        assert.equal(detailHtml.includes(FAKE_SENTRY_ORG_SLUG), false);

        const ticketRes = await orgBPage.goto(
          `${BASE}/support/${PROJECT_SLUG}/tickets/${consentTicketId}`,
        );
        assert.equal(ticketRes.status(), 404, "Cross-org ticket detail must return 404");
        assert.equal(await orgBPage.getByTestId("ticket-external-evidence-section").count(), 0);

        const getConfigRes = await fetch(
          `${BASE}/api/support/products/${encodeURIComponent(productId)}/environments/${encodeURIComponent(envId)}/connectors/sentry`,
          {
            headers: { cookie: `${COOKIE}=${orgBToken}` },
          },
        );
        assert.equal(getConfigRes.status, 404, "Cross-org GET connector config must return 404");

        const listLinksRes = await fetch(
          `${BASE}/api/support/products/${encodeURIComponent(productId)}/tickets/${encodeURIComponent(consentTicketId)}/evidence-links`,
          {
            headers: { cookie: `${COOKIE}=${orgBToken}` },
          },
        );
        assert.equal(listLinksRes.status, 404, "Cross-org GET evidence-links must return 404");
      } finally {
        await orgBCtx.close();
      }
    });
    await step("no outbound browser requests were made to sentry.io, posthog.com, or evil.example.com", async () => {
      assert.deepEqual(outboundViolations, []);
    });
  } finally {
    await browser.close();
  }

  console.log(results.join("\n"));
  const failed = results.filter((r) => r.startsWith("FAIL")).length;
  console.log(`---\npassed=${results.length - failed} failed=${failed}`);
  process.exit(failed ? 1 : 0);
})();
