/**
 * P8-02C — Browser E2E for read-only Support Product Registry UI (/support and /support/[slug]):
 * - org_admin sees nav link "Hỗ trợ khách hàng", product list, and detail (product, environments, releases);
 * - viewer can read list and detail;
 * - project_member (lacks support_product:read) does not see nav link and gets permission notice on /support;
 * - user in another org (org-test-b) does not see org-test-a's support product and gets 404 on detail;
 * - identity_verification_secret_ref string never appears in rendered page HTML or visible text;
 * - zero <form> and zero <button> in <main> (read-only);
 * - basic a11y checks (html[lang="vi"], single h1, skip link, aria-current="page").
 * Fake data only. See tests/e2e/README.md.
 */
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { createHash, randomBytes } = require("node:crypto");
const { execFileSync } = require("node:child_process");

const BASE = process.env.BASE_URL;
const COOKIE = "__Host-cc_session";
const SECRET_REF = "env:AIDEV_SECRET_SUPPORT_TEST_ONLY";
const PROJECT_SLUG = "support-e2e-proj";
const PRODUCT_SLUG = "support-e2e-app";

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
  const githubUserId = 900000089;

  const sql = `
    INSERT INTO users (github_user_id, github_login)
    VALUES (${githubUserId}, 'test-user-org-b')
    ON CONFLICT (github_user_id) DO NOTHING;

    INSERT INTO user_allowlist (github_user_id, note)
    VALUES (${githubUserId}, 'e2e cross-org user')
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

    INSERT INTO sessions (user_id, token_hash, expires_at)
    SELECT id, decode('${hash}', 'hex'), now() + interval '1 hour'
      FROM users
     WHERE github_user_id = ${githubUserId};
  `;
  execFileSync("psql", ["-w", "-X", "-q", "-d", dbUrl, "-c", sql]);
  return token;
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
    const adminCtx = await contextFor(browser, process.env.ADMIN_TOKEN);
    const adminPage = await adminCtx.newPage();

    await step("seed fake project, support product, environment, and release via API", async () => {
      const projRes = await adminCtx.request.post(`${BASE}/api/projects`, {
        data: { slug: PROJECT_SLUG, name: "Support E2E Project" },
        headers: { Origin: BASE },
      });
      assert.ok(projRes.ok() || projRes.status() === 409, `create project: ${projRes.status()}`);

      const prodRes = await adminCtx.request.post(`${BASE}/api/projects/${PROJECT_SLUG}/support-product`, {
        data: { product_slug: PRODUCT_SLUG, display_name: "Support E2E Product", status: "active" },
        headers: { Origin: BASE },
      });
      assert.ok(prodRes.ok() || prodRes.status() === 409, `create product: ${prodRes.status()}`);

      const envRes = await adminCtx.request.post(
        `${BASE}/api/projects/${PROJECT_SLUG}/support-product/environments`,
        {
          data: {
            environment: "staging",
            allowed_origins: ["https://staging.example.com"],
            identity_verification_secret_ref: SECRET_REF,
          },
          headers: { Origin: BASE },
        },
      );
      assert.ok(envRes.ok() || envRes.status() === 409, `create env: ${envRes.status()}`);

      const relRes = await adminCtx.request.post(
        `${BASE}/api/projects/${PROJECT_SLUG}/support-product/environments/staging/releases`,
        {
          data: {
            release_version: "1.0.0",
            target_sha: "1".repeat(40),
            release_manifest_digest: `sha256:${"a".repeat(64)}`,
            deployed_at: "2026-12-07T01:00:00.000Z",
          },
          headers: { Origin: BASE },
        },
      );
      assert.ok(relRes.ok() || relRes.status() === 409, `create release: ${relRes.status()}`);
    });

    await step("org_admin sees nav link, support list, detail, config forms and no secret_ref", async () => {
      await adminPage.goto(`${BASE}/`);
      const navMain = adminPage.getByRole("navigation", { name: "Điều hướng chính" });
      const navLink = navMain.getByRole("link", { name: "Hỗ trợ khách hàng" });
      await navLink.waitFor();
      await navLink.click();

      await adminPage.waitForURL(`${BASE}/support`);
      await adminPage.getByRole("heading", { name: /Hỗ trợ khách hàng/ }).waitFor();
      assert.equal(await navLink.getAttribute("aria-current"), "page");

      await adminPage.getByText("Gateway hỗ trợ đang tắt mặc định (SUPPORT_GATEWAY_ENABLED)").waitFor();
      const row = adminPage.getByTestId(`support-product-${PROJECT_SLUG}`);
      await row.waitFor();
      assert.match(await row.innerText(), /Support E2E Product/);
      assert.match(await row.innerText(), /Đang bật/);
      assert.match(await row.innerText(), /\b1\b/);

      assert.equal(await adminPage.locator("main form").count(), 0);
      assert.equal(await adminPage.locator("main button").count(), 0);

      // Navigate to detail
      await row.getByRole("link", { name: "Support E2E Product" }).click();
      await adminPage.waitForURL(`${BASE}/support/${PROJECT_SLUG}`);
      await adminPage.getByRole("heading", { name: /Support E2E Product/ }).waitFor();

      const envRow = adminPage.getByTestId("support-env-staging");
      await envRow.waitFor();
      assert.match(await envRow.innerText(), /https:\/\/staging\.example\.com/);
      assert.match(await envRow.innerText(), /pk_stg_/);
      assert.match(await envRow.innerText(), /Đang bật/);
      assert.match(await envRow.innerText(), /Đã cấu hình/);

      const releasesSection = adminPage.getByTestId("support-releases-staging");
      await releasesSection.waitFor();
      assert.match(await releasesSection.innerText(), /1\.0\.0/);
      assert.match(await releasesSection.innerText(), /sha256:aaaaaaaaaaaa/);

      const html = await adminPage.content();
      assert.equal(html.includes(SECRET_REF), false, "secret_ref must not appear in detail HTML");
      assert.equal(
        html.includes("AIDEV_SECRET_SUPPORT_TEST_ONLY"),
        false,
        "secret_ref name must not appear in detail HTML",
      );

      // P8-UI-02: writers (support_product:write) get config forms; secret_ref inputs are never prefilled.
      await adminPage.getByTestId("support-product-edit-form").waitFor();
      await adminPage.getByTestId("support-env-edit-form-staging").waitFor();
      await adminPage.getByTestId("support-release-create-form-staging").waitFor();
      const secretInputs = adminPage.locator('main input[name="identity_verification_secret_ref"]');
      for (let i = 0; i < (await secretInputs.count()); i++) {
        assert.equal(await secretInputs.nth(i).inputValue(), "", "secret_ref input must not be prefilled");
      }
    });

    await step("a11y checks on /support and /support/[slug]: lang=vi, single h1, skip link", async () => {
      for (const path of ["/support", `/support/${PROJECT_SLUG}`]) {
        await adminPage.goto(`${BASE}${path}`);
        await adminPage.locator("h1").waitFor();

        const lang = await adminPage.evaluate(() => globalThis.document.documentElement.getAttribute("lang"));
        assert.equal(lang, "vi", `html lang must be 'vi' on ${path}`);

        const h1Count = await adminPage.locator("h1").count();
        assert.equal(h1Count, 1, `Expected 1 h1 on ${path}, found ${h1Count}`);
      }

      await adminPage.goto(`${BASE}/support`);
      await adminPage.keyboard.press("Tab");
      const activeHref = await adminPage.evaluate(() => globalThis.document.activeElement?.getAttribute("href"));
      assert.equal(activeHref, "#main-content", "First Tab must focus skip link");
    });

    await step("viewer can read /support and /support/[slug] without secret_ref", async () => {
      const viewerCtx = await contextFor(browser, process.env.VIEWER_TOKEN);
      const vpage = await viewerCtx.newPage();

      await vpage.goto(`${BASE}/support`);
      await vpage.getByTestId(`support-product-${PROJECT_SLUG}`).waitFor();

      await vpage.goto(`${BASE}/support/${PROJECT_SLUG}`);
      await vpage.getByTestId("support-env-staging").waitFor();
      await vpage.getByTestId("support-releases-staging").getByText("1.0.0").waitFor();

      const html = await vpage.content();
      assert.equal(html.includes(SECRET_REF), false, "viewer detail must not contain secret_ref");
      assert.equal(await vpage.locator("main form").count(), 0);
      assert.equal(await vpage.locator("main button").count(), 0);
    });

    await step("user without support_product:read (project_member) sees no nav link and gets permission notice", async () => {
      const pmCtx = await contextFor(browser, process.env.PM_TOKEN);
      const pmPage = await pmCtx.newPage();

      await pmPage.goto(`${BASE}/`);
      assert.equal(await pmPage.getByRole("link", { name: "Hỗ trợ khách hàng" }).count(), 0);

      await pmPage.goto(`${BASE}/support`);
      await pmPage.getByText("Bạn chưa có quyền xem").waitFor();
      assert.equal(await pmPage.getByTestId(`support-product-${PROJECT_SLUG}`).count(), 0);
    });

    await step("user in another org (org-test-b) does not see org-test-a support product", async () => {
      const orgBToken = createOtherOrgUserSession();
      const orgBCtx = await contextFor(browser, orgBToken);
      const orgBPage = await orgBCtx.newPage();

      await orgBPage.goto(`${BASE}/support`);
      await orgBPage.getByRole("heading", { name: /Hỗ trợ khách hàng/ }).waitFor();
      assert.equal(await orgBPage.getByTestId(`support-product-${PROJECT_SLUG}`).count(), 0);

      const detailRes = await orgBPage.goto(`${BASE}/support/${PROJECT_SLUG}`);
      assert.equal(detailRes.status(), 404);
    });
  } finally {
    await browser.close();
  }

  console.log(results.join("\n"));
  const failed = results.filter((r) => r.startsWith("FAIL")).length;
  console.log(`---\npassed=${results.length - failed} failed=${failed}`);
  process.exit(failed ? 1 : 0);
})();
