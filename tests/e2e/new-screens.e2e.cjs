/**
 * QA-E2E-014 — Browser E2E for 0.10–0.14 screens and F-05 hardening:
 * 1. usageMode (GEM-5): org_admin switches mode (blocked at passkey step-up when no passkey is registered / not stepped-up);
 *    maintainer/viewer do not see the button; direct API without step-up returns 403 step_up_required.
 * 2. Provider API key (SEC-3): write-only password form, never reveals saved value, clears input and requires step-up,
 *    no plaintext key in DOM or API responses; configured row shows masked hint only and hides buttons for maintainer/viewer.
 * 3. Model filtering by provider (GEM-6): anthropic account shows anthropic models only; google account shows no
 *    models + guidance banner when GEMINI_CODING_ENABLED is off; GET /agent-models omits google entry.
 * 4. Monthly budgets & org switch (MO-15): multi-org user switches org in header switcher -> /budgets updates to active
 *    org only and never leaks the other org's budget or account rows (even with forged query params).
 * 5. 415 F-05: native urlencoded form on / (POST /auth/active-org) and logout (POST /auth/logout) continue to work,
 *    while non-allowlisted form-urlencoded write routes are rejected with 415 unsupported_media_type.
 *
 * Fake data only. See tests/e2e/README.md.
 */
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { createHash, randomBytes } = require("node:crypto");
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

function createFakeMultiOrgSession() {
  const token = randomBytes(32).toString("base64url");
  const hash = createHash("sha256").update(token).digest("hex");
  const githubUserId = 900000091;

  runPsql(`
    INSERT INTO users (github_user_id, github_login)
    VALUES (${githubUserId}, 'test-multi-org-01')
    ON CONFLICT (github_user_id) DO NOTHING;

    INSERT INTO user_allowlist (github_user_id, note)
    VALUES (${githubUserId}, 'Hoc vien Test 01 E2E')
    ON CONFLICT (github_user_id) DO NOTHING;

    INSERT INTO roles (org_id, key, name)
    SELECT o.id, 'viewer', 'viewer'
      FROM orgs o
     WHERE o.slug IN ('org-test-a', 'org-test-b')
    ON CONFLICT (org_id, key) DO NOTHING;

    INSERT INTO role_bindings (org_id, user_id, role_id)
    SELECT o.id, u.id, r.id
      FROM orgs o
      JOIN roles r ON r.org_id = o.id AND r.key = 'viewer'
      JOIN users u ON u.github_user_id = ${githubUserId}
     WHERE o.slug IN ('org-test-a', 'org-test-b')
    ON CONFLICT DO NOTHING;

    INSERT INTO sessions (user_id, token_hash, expires_at, active_org_id)
    SELECT u.id, decode('${hash}', 'hex'), now() + interval '1 hour', o.id
      FROM users u
      CROSS JOIN orgs o
     WHERE u.github_user_id = ${githubUserId}
       AND o.slug = 'org-test-a';
  `);
  return token;
}

function seedMultiOrgBudgetIsolationData() {
  runPsql(`
    INSERT INTO org_budgets (org_id, provider, monthly_budget_usd_micros, timezone)
    SELECT o.id, 'anthropic', 12000000, 'Asia/Ho_Chi_Minh'
      FROM orgs o WHERE o.slug = 'org-test-a'
    ON CONFLICT (org_id, provider) DO UPDATE
      SET monthly_budget_usd_micros = EXCLUDED.monthly_budget_usd_micros;

    INSERT INTO org_budgets (org_id, provider, monthly_budget_usd_micros, timezone)
    SELECT o.id, 'anthropic', 45000000, 'Asia/Ho_Chi_Minh'
      FROM orgs o WHERE o.slug = 'org-test-b'
    ON CONFLICT (org_id, provider) DO UPDATE
      SET monthly_budget_usd_micros = EXCLUDED.monthly_budget_usd_micros;

    INSERT INTO provider_accounts (org_id, slug, name, provider, usage_mode, license_status, monthly_budget_usd)
    SELECT o.id, 'qa14-budget-acct-a', 'QA14 Budget Org A', 'anthropic', 'api', 'approved', 8.000000
      FROM orgs o WHERE o.slug = 'org-test-a'
    ON CONFLICT (org_id, slug) DO NOTHING;

    INSERT INTO provider_accounts (org_id, slug, name, provider, usage_mode, license_status, monthly_budget_usd)
    SELECT o.id, 'qa14-budget-acct-b', 'QA14 Budget Org B', 'anthropic', 'api', 'approved', 29.000000
      FROM orgs o WHERE o.slug = 'org-test-b'
    ON CONFLICT (org_id, slug) DO NOTHING;
  `);
}

function seedConfiguredSecretAccount() {
  runPsql(`
    INSERT INTO provider_accounts (org_id, slug, name, provider, usage_mode, license_status)
    SELECT o.id, 'qa14-sec3-configured', 'QA14 SEC3 Configured', 'anthropic', 'api', 'approved'
      FROM orgs o WHERE o.slug = 'org-test-a'
    ON CONFLICT (org_id, slug) DO NOTHING;

    INSERT INTO provider_secrets (
      org_id, provider_account_id, ciphertext, nonce, auth_tag, wrapped_dek, kek_version, key_hint, created_by_github_user_id
    )
    SELECT pa.org_id,
           pa.id,
           decode('0102030405060708', 'hex'),
           decode('000102030405060708090a0b', 'hex'),
           decode('000102030405060708090a0b0c0d0e0f', 'hex'),
           decode('1122334455667788', 'hex'),
           1,
           'FAKE',
           900000001
      FROM provider_accounts pa
      JOIN orgs o ON o.id = pa.org_id
     WHERE o.slug = 'org-test-a'
       AND pa.slug = 'qa14-sec3-configured'
    ON CONFLICT (provider_account_id) DO NOTHING;

    UPDATE provider_accounts pa
       SET secret_ref = 'db:' || pa.id::text
      FROM orgs o
     WHERE pa.org_id = o.id
       AND o.slug = 'org-test-a'
       AND pa.slug = 'qa14-sec3-configured';
  `);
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
    adminPage.on("dialog", (d) => d.accept());

    const maintCtx = await contextFor(browser, process.env.MAINT_TOKEN);
    const maintPage = await maintCtx.newPage();
    maintPage.on("dialog", (d) => d.accept());

    const viewerCtx = await contextFor(browser, process.env.VIEWER_TOKEN);
    const viewerPage = await viewerCtx.newPage();

    // -----------------------------------------------------------------------
    // 1. usageMode (GEM-5)
    // -----------------------------------------------------------------------
    await step("GEM-5: org_admin sees usageMode confirm dialog and is blocked at passkey step-up when not stepped-up", async () => {
      await adminPage.goto(`${BASE}/provider-accounts`);
      await adminPage.getByLabel("Mã (slug)").fill("qa14-gem5-google");
      await adminPage.getByLabel("Tên").fill("QA14 GEM5 Google");
      await adminPage.locator('select[name="provider"]').selectOption("google");
      await adminPage.getByRole("button", { name: "Tạo tài khoản" }).click();

      const row = adminPage.getByTestId("pa-qa14-gem5-google");
      await row.getByTestId("usage-mode").filter({ hasText: "Hỗ trợ" }).waitFor();
      await row.getByTestId("secret-ref-status").filter({ hasText: "Không cần" }).waitFor();

      await row.getByTestId("change-usage-mode-qa14-gem5-google").click();
      const dialog = adminPage.getByRole("dialog");
      await dialog.waitFor();
      await dialog.getByText(/API: nền tảng gọi provider bằng key và tính vào ngân sách/).waitFor();
      await dialog.getByRole("button", { name: "Đổi chế độ" }).click();

      const alert = row.getByTestId("usage-mode-actions-qa14-gem5-google").getByRole("alert");
      await alert.waitFor();
      const alertText = await alert.innerText();
      assert.match(alertText, /chưa đăng ký passkey/i);
      assert.doesNotMatch(alertText, /chưa được cấu hình/i);

      // Mode must remain unchanged ("Hỗ trợ") after blocked step-up
      await row.getByTestId("usage-mode").filter({ hasText: "Hỗ trợ" }).waitFor();

      // Direct API call without step-up must be rejected with 403 step_up_required
      const apiRes = await adminPage.evaluate(async (base) => {
        const r = await fetch("/api/provider-accounts/qa14-gem5-google/usage-mode", {
          method: "PUT",
          headers: { "Content-Type": "application/json", Origin: base },
          body: JSON.stringify({ usageMode: "api" }),
        });
        return { status: r.status, text: await r.text() };
      }, BASE);
      assert.equal(apiRes.status, 403);
      assert.ok(apiRes.text.includes("step_up_required"), `Expected step_up_required, got: ${apiRes.text}`);
    });

    await step("GEM-5: maintainer and viewer do not see Đổi chế độ button and cannot call API", async () => {
      await maintPage.goto(`${BASE}/provider-accounts`);
      await maintPage.getByTestId("pa-qa14-gem5-google").waitFor();
      assert.equal(await maintPage.getByRole("button", { name: "Đổi chế độ" }).count(), 0);
      assert.equal(await maintPage.getByTestId("change-usage-mode-qa14-gem5-google").count(), 0);

      const maintApiRes = await maintPage.evaluate(async (base) => {
        const r = await fetch("/api/provider-accounts/qa14-gem5-google/usage-mode", {
          method: "PUT",
          headers: { "Content-Type": "application/json", Origin: base },
          body: JSON.stringify({ usageMode: "api" }),
        });
        return r.status;
      }, BASE);
      assert.equal(maintApiRes, 403);

      await viewerPage.goto(`${BASE}/provider-accounts`);
      await viewerPage.getByTestId("pa-qa14-gem5-google").waitFor();
      assert.equal(await viewerPage.getByRole("button", { name: "Đổi chế độ" }).count(), 0);
      assert.equal(await viewerPage.getByTestId("change-usage-mode-qa14-gem5-google").count(), 0);
    });

    // -----------------------------------------------------------------------
    // 2. Provider API key write-only UI & step-up (SEC-3)
    // -----------------------------------------------------------------------
    await step("SEC-3: write-only key form clears input, requires step-up, and never exposes plaintext in DOM", async () => {
      await adminPage.goto(`${BASE}/provider-accounts`);
      await adminPage.getByLabel("Mã (slug)").fill("qa14-sec3-claude");
      await adminPage.getByLabel("Tên").fill("QA14 SEC3 Claude");
      await adminPage.locator('select[name="provider"]').selectOption("anthropic");
      await adminPage.getByRole("button", { name: "Tạo tài khoản" }).click();

      const row = adminPage.getByTestId("pa-qa14-sec3-claude");
      await row.getByTestId("secret-ref-status").filter({ hasText: "Chưa có" }).waitFor();
      await row.locator('select[name="licenseStatus"]').selectOption("approved");
      await row.getByRole("button", { name: "Đổi giấy phép", exact: true }).click();
      await row.getByTestId("license-status").filter({ hasText: "Đã duyệt" }).waitFor();

      assert.equal(await adminPage.locator('input[name="secretRef"]').count(), 0);

      await row.getByTestId("set-secret-qa14-sec3-claude").click();
      const keyInput = row.locator('input[name="apiKey"]');
      await keyInput.waitFor();
      assert.equal(await keyInput.getAttribute("type"), "password");
      assert.equal(await keyInput.getAttribute("autocomplete"), "off");
      assert.equal(await keyInput.inputValue(), "");

      // Build fake non-secret key at runtime (never literal token pattern)
      const fakeKey = ["qa14", "fake", "provider", "key", "only", "00001234"].join("-");
      await keyInput.fill(fakeKey);
      await row.getByRole("button", { name: "Lưu key" }).click();

      const secretAlert = row.getByTestId("secret-actions-qa14-sec3-claude").getByRole("alert");
      await secretAlert.waitFor();
      const secretAlertText = await secretAlert.innerText();
      assert.match(secretAlertText, /chưa đăng ký passkey/i);
      assert.doesNotMatch(secretAlertText, /chưa được cấu hình/i);

      // Input state is cleared immediately and plaintext never appears in DOM
      assert.equal(await keyInput.inputValue(), "");
      assert.ok(!(await adminPage.content()).includes(fakeKey), "DOM HTML must not contain submitted key");
      assert.ok(!(await adminPage.locator("body").innerText()).includes(fakeKey), "Visible text must not contain submitted key");

      // Direct PUT /secret without step-up returns 403 step_up_required and never echoes key
      const apiRes = await adminPage.evaluate(
        async ({ base, k }) => {
          const r = await fetch("/api/provider-accounts/qa14-sec3-claude/secret", {
            method: "PUT",
            headers: { "Content-Type": "application/json", Origin: base },
            body: JSON.stringify({ apiKey: k }),
          });
          return { status: r.status, text: await r.text() };
        },
        { base: BASE, k: fakeKey },
      );
      assert.equal(apiRes.status, 403);
      assert.ok(apiRes.text.includes("step_up_required"));
      assert.ok(!apiRes.text.includes(fakeKey));
    });

    await step("SEC-3: configured account shows masked hint only, write-only Thay key form, and hides key buttons from maintainer/viewer", async () => {
      seedConfiguredSecretAccount();

      await adminPage.goto(`${BASE}/provider-accounts`);
      const row = adminPage.getByTestId("pa-qa14-sec3-configured");
      await row.getByTestId("secret-ref-status").filter({ hasText: /Đã cấu hình · …FAKE/ }).waitFor();
      await row.getByTestId("rotate-secret-qa14-sec3-configured").waitFor();
      await row.getByTestId("delete-secret-qa14-sec3-configured").waitFor();

      await row.getByTestId("rotate-secret-qa14-sec3-configured").click();
      const rotateInput = row.locator('input[name="apiKey"]');
      await rotateInput.waitFor();
      assert.equal(await rotateInput.getAttribute("type"), "password");
      assert.equal(await rotateInput.inputValue(), "");

      for (const page of [maintPage, viewerPage]) {
        await page.goto(`${BASE}/provider-accounts`);
        const r = page.getByTestId("pa-qa14-sec3-configured");
        await r.getByTestId("secret-ref-status").filter({ hasText: /Đã cấu hình · …FAKE/ }).waitFor();
        assert.equal(await r.getByRole("button", { name: /Đặt key|Thay key|Xoá key/ }).count(), 0);
      }
    });

    // -----------------------------------------------------------------------
    // 3. Model filtering by provider (GEM-6)
    // -----------------------------------------------------------------------
    await step("GEM-6: agent model select filters by provider and omits google models when GEMINI_CODING_ENABLED is off", async () => {
      await adminPage.goto(`${BASE}/provider-accounts`);
      const googleRow = adminPage.getByTestId("pa-qa14-gem5-google");
      await googleRow.locator('select[name="licenseStatus"]').selectOption("approved");
      await googleRow.getByRole("button", { name: "Đổi giấy phép", exact: true }).click();
      await googleRow.getByTestId("license-status").filter({ hasText: "Đã duyệt" }).waitFor();

      // Verify GET /api/agent-models omits google when GEMINI_CODING_ENABLED is false
      const modelsPayload = await adminPage.evaluate(async () => {
        const r = await fetch("/api/agent-models");
        return { status: r.status, body: await r.json() };
      });
      assert.equal(modelsPayload.status, 200);
      assert.ok(Array.isArray(modelsPayload.body.byProvider));
      assert.ok(modelsPayload.body.byProvider.some((p) => p.provider === "anthropic"));
      assert.ok(!modelsPayload.body.byProvider.some((p) => p.provider === "google"));

      await adminPage.goto(`${BASE}/agents`);
      const createForm = adminPage.getByRole("form", { name: "Tạo agent" });
      await createForm.waitFor();

      const accountSelect = createForm.locator('select[name="providerAccountSlug"]');
      const modelSelect = createForm.getByTestId("agent-model-select");

      // Select approved anthropic account -> anthropic models only, no gemini models
      await accountSelect.selectOption("qa14-sec3-claude");
      const anthValues = await modelSelect.locator("option").evaluateAll((opts) => opts.map((o) => o.value));
      assert.ok(anthValues.includes("claude-opus-5-5"), `Expected claude-opus-5-5 in ${anthValues.join(",")}`);
      assert.ok(!anthValues.some((v) => v.includes("gemini")), "Anthropic selection must not list gemini models");
      assert.equal(await createForm.getByTestId("gemini-models-empty").count(), 0);

      await modelSelect.selectOption("claude-opus-5-5");

      // Switch to approved google account -> model resets to blank, no anthropic/google models, empty banner shown
      await accountSelect.selectOption("qa14-gem5-google");
      assert.equal(await modelSelect.inputValue(), "");
      const googleValues = await modelSelect.locator("option").evaluateAll((opts) => opts.map((o) => o.value));
      assert.deepEqual(googleValues, [""]);
      await createForm.getByTestId("gemini-models-empty").waitFor();

      // Switch back to anthropic -> anthropic options return
      await accountSelect.selectOption("qa14-sec3-claude");
      const restoredValues = await modelSelect.locator("option").evaluateAll((opts) => opts.map((o) => o.value));
      assert.ok(restoredValues.includes("claude-opus-5-5"));
      assert.equal(await createForm.getByTestId("gemini-models-empty").count(), 0);
    });

    // -----------------------------------------------------------------------
    // 4 & 5. Multi-org budgets (MO-15) + F-05 urlencoded active-org & logout
    // -----------------------------------------------------------------------
    seedMultiOrgBudgetIsolationData();
    const multiToken = createFakeMultiOrgSession();
    const multiCtx = await contextFor(browser, multiToken);
    const multiPage = await multiCtx.newPage();

    await step("MO-15: multi-org user sees active org budgets only and switches via header OrgSwitcher without cross-org leak", async () => {
      await multiPage.goto(`${BASE}/budgets`);
      await multiPage.getByRole("heading", { name: /Ngân sách tháng — org-test-a/ }).waitFor();
      await multiPage.getByTestId("header-active-org").filter({ hasText: "org-test-a" }).waitFor();
      await multiPage.getByTestId("org-budget-anthropic").filter({ hasText: "$12.00" }).waitFor();
      await multiPage.getByTestId("account-budget-qa14-budget-acct-a").waitFor();
      assert.equal(await multiPage.getByTestId("account-budget-qa14-budget-acct-b").count(), 0);
      assert.ok(!(await multiPage.content()).includes("qa14-budget-acct-b"));

      // Switch active org via header OrgSwitcher to org-test-b
      await multiPage.getByTestId("header-org-switcher").selectOption("org-test-b");
      await multiPage.getByRole("heading", { name: /Ngân sách tháng — org-test-b/ }).waitFor();
      await multiPage.getByTestId("header-active-org").filter({ hasText: "org-test-b" }).waitFor();
      await multiPage.getByTestId("org-budget-anthropic").filter({ hasText: "$45.00" }).waitFor();
      await multiPage.getByTestId("account-budget-qa14-budget-acct-b").waitFor();
      assert.equal(await multiPage.getByTestId("account-budget-qa14-budget-acct-a").count(), 0);
      // After a client-side switch the document still holds the previous render's inline RSC payload (org A, which this
      // user may legitimately see). Reload so the raw HTML check covers only the server render for org B.
      await multiPage.reload();
      await multiPage.getByRole("heading", { name: /Ngân sách tháng — org-test-b/ }).waitFor();
      assert.ok(!(await multiPage.content()).includes("qa14-budget-acct-a"));

      // Passing forged query params targeting org-test-a must be ignored
      await multiPage.goto(`${BASE}/budgets?orgId=00000000-0000-0000-0000-000000000000&orgSlug=org-test-a`);
      await multiPage.getByRole("heading", { name: /Ngân sách tháng — org-test-b/ }).waitFor();
      await multiPage.getByTestId("account-budget-qa14-budget-acct-b").waitFor();
      assert.equal(await multiPage.getByTestId("account-budget-qa14-budget-acct-a").count(), 0);
    });

    await step("415 F-05: native urlencoded org switch on / works, other urlencoded write routes return 415, and logout revokes session", async () => {
      await multiPage.goto(`${BASE}/`);
      await multiPage.getByText(/Tổ chức:\s*org-test-b/).waitFor();

      const switchToAReq = multiPage.waitForRequest(
        (req) => req.method() === "POST" && new URL(req.url()).pathname === "/auth/active-org",
      );
      const switchToARes = multiPage.waitForResponse(
        (res) => res.request().method() === "POST" && new URL(res.url()).pathname === "/auth/active-org",
      );
      await multiPage.locator('form[action="/auth/active-org"] button', { hasText: "org-test-a" }).click();
      const reqA = await switchToAReq;
      const resA = await switchToARes;
      assert.ok(
        (reqA.headers()["content-type"] || "").includes("application/x-www-form-urlencoded"),
        "Home form must submit application/x-www-form-urlencoded",
      );
      assert.equal(resA.status(), 303);
      await multiPage.getByText(/Tổ chức:\s*org-test-a/).waitFor();

      // Switch back to org-test-b via home form
      await multiPage.locator('form[action="/auth/active-org"] button', { hasText: "org-test-b" }).click();
      await multiPage.getByText(/Tổ chức:\s*org-test-b/).waitFor();

      // Verify non-allowlisted route rejects application/x-www-form-urlencoded with 415
      const f05Res = await adminPage.evaluate(async (base) => {
        const r = await fetch("/api/projects", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: base },
          body: "slug=blocked-f05&name=Blocked",
        });
        return { status: r.status, text: await r.text() };
      }, BASE);
      assert.equal(f05Res.status, 415);
      assert.ok(f05Res.text.includes("unsupported_media_type"));

      // Logout via header form must succeed and revoke the dedicated session
      await multiPage.getByRole("button", { name: "Đăng xuất" }).click();
      await multiPage.waitForURL(/\/login/);
      await multiPage.getByRole("heading", { name: /AI Dev Team Control Center/ }).waitFor();

      // Subsequent visit to protected page redirects back to /login
      await multiPage.goto(`${BASE}/budgets`);
      await multiPage.waitForURL(/\/login/);
    });
  } finally {
    await browser.close();
  }

  console.log(results.join("\n"));
  const failed = results.filter((r) => r.startsWith("FAIL")).length;
  console.log(`---\npassed=${results.length - failed} failed=${failed}`);
  process.exit(failed ? 1 : 0);
})();
