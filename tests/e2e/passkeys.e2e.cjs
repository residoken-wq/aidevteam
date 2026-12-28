/**
 * QA-E2E-017 (SEC-2) — Browser E2E for passkey registration, step-up, and revocation
 * using Chromium CDP WebAuthn virtual authenticator:
 * 1. Register a passkey from /profile as fake org_admin; assert it is listed and persists across reload.
 * 2. Trigger a step-up flow (GEM-5 `Đổi chế độ` on /provider-accounts) and assert step-up + action succeed.
 * 3. Revoke/delete the passkey from /profile (via step-up), assert it is gone and session step-up is cleared.
 *
 * Fake data only. See tests/e2e/README.md.
 */
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");

const BASE = process.env.BASE_URL;
const COOKIE = "__Host-cc_session";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

  let adminCtx;
  let cdp;
  let authenticatorId = null;
  let registeredPasskeyId = null;
  const providerAccountSlug = "qa17-passkey-google";

  try {
    adminCtx = await contextFor(browser, process.env.ADMIN_TOKEN);
    const adminPage = await adminCtx.newPage();

    cdp = await adminCtx.newCDPSession(adminPage);
    await cdp.send("WebAuthn.enable");
    const added = await cdp.send("WebAuthn.addVirtualAuthenticator", {
      options: {
        protocol: "ctap2",
        transport: "internal",
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });
    authenticatorId = added.authenticatorId;
    assert.ok(authenticatorId, "Virtual authenticator id must be returned");

    await step("SEC-2: org_admin registers a passkey from /profile with virtual authenticator", async () => {
      await adminPage.goto(`${BASE}/profile`);
      await adminPage.getByTestId("passkeys-section").waitFor();
      assert.equal(
        await adminPage.getByTestId("passkeys-unavailable").count(),
        0,
        "WebAuthn must be configured in E2E API environment",
      );
      await adminPage.getByTestId("passkeys-empty").waitFor();

      await adminPage.locator("#passkey-label").fill("E2E Virtual Touch ID");

      const regOptResPromise = adminPage.waitForResponse(
        (res) => res.request().method() === "POST" && new URL(res.url()).pathname === "/auth/passkeys/registration/options",
      );
      const regVerifyResPromise = adminPage.waitForResponse(
        (res) => res.request().method() === "POST" && new URL(res.url()).pathname === "/auth/passkeys/registration/verify",
      );

      await adminPage.getByTestId("add-passkey-btn").click();

      const regOptRes = await regOptResPromise;
      assert.equal(regOptRes.status(), 200, "registration/options must return 200");
      const regVerifyRes = await regVerifyResPromise;
      assert.equal(regVerifyRes.status(), 201, "registration/verify must return 201");

      const created = await regVerifyRes.json();
      assert.ok(UUID_RE.test(String(created.id)), `Expected UUID passkey id, got ${created.id}`);
      assert.equal(created.label, "E2E Virtual Touch ID");
      assert.equal("publicKey" in created, false, "Passkey DTO must not expose publicKey");
      assert.equal("public_key" in created, false, "Passkey DTO must not expose public_key");
      registeredPasskeyId = created.id;

      await adminPage.getByTestId("passkeys-notice").filter({ hasText: "Đã thêm passkey mới." }).waitFor();
      const row = adminPage.getByTestId(`passkey-row-${registeredPasskeyId}`);
      await row.waitFor();
      await row.filter({ hasText: "E2E Virtual Touch ID" }).waitFor();
      await row.filter({ hasText: "internal" }).waitFor();
      await row.filter({ hasText: "Chưa sử dụng" }).waitFor();
      assert.equal(await adminPage.getByTestId("passkeys-empty").count(), 0);

      // Reload /profile to confirm persistence from GET /auth/passkeys
      await adminPage.reload();
      await adminPage.getByTestId(`passkey-row-${registeredPasskeyId}`).filter({ hasText: "E2E Virtual Touch ID" }).waitFor();
    });

    await step("SEC-2: step-up succeeds on /provider-accounts Đổi chế độ with virtual authenticator", async () => {
      await adminPage.goto(`${BASE}/provider-accounts`);
      await adminPage.getByLabel("Mã (slug)").fill(providerAccountSlug);
      await adminPage.getByLabel("Tên").fill("QA17 Passkey Google");
      await adminPage.locator('select[name="provider"]').selectOption("google");
      await adminPage.getByRole("button", { name: "Tạo tài khoản" }).click();

      const paRow = adminPage.getByTestId(`pa-${providerAccountSlug}`);
      await paRow.waitFor();
      await paRow.getByTestId("usage-mode").filter({ hasText: "Hỗ trợ" }).waitFor();

      await paRow.getByTestId(`change-usage-mode-${providerAccountSlug}`).click();
      const dialog = adminPage.getByRole("dialog");
      await dialog.waitFor();

      const stepOptResPromise = adminPage.waitForResponse(
        (res) => res.request().method() === "POST" && new URL(res.url()).pathname === "/auth/step-up/options",
      );
      const stepVerifyResPromise = adminPage.waitForResponse(
        (res) => res.request().method() === "POST" && new URL(res.url()).pathname === "/auth/step-up/verify",
      );
      const usageModeResPromise = adminPage.waitForResponse(
        (res) =>
          res.request().method() === "PUT" &&
          new URL(res.url()).pathname === `/api/provider-accounts/${providerAccountSlug}/usage-mode`,
      );

      await dialog.getByRole("button", { name: "Đổi chế độ" }).click();

      const stepOptRes = await stepOptResPromise;
      assert.equal(stepOptRes.status(), 200, "step-up/options must return 200");
      const stepVerifyRes = await stepVerifyResPromise;
      assert.equal(stepVerifyRes.status(), 200, "step-up/verify must return 200");
      const stepVerifyBody = await stepVerifyRes.json();
      assert.equal(stepVerifyBody.verified, true);
      assert.ok(typeof stepVerifyBody.stepUpExpiresAt === "string" && stepVerifyBody.stepUpExpiresAt.length > 0);

      const usageModeRes = await usageModeResPromise;
      assert.equal(usageModeRes.status(), 200, "usage-mode PUT must succeed after step-up");

      await paRow
        .getByTestId(`usage-mode-actions-${providerAccountSlug}`)
        .getByRole("status")
        .filter({ hasText: "Đã đổi chế độ sang API." })
        .waitFor();
      await paRow.getByTestId("usage-mode").filter({ hasText: "API (nền tảng gọi bằng key)" }).waitFor();
    });

    await step("SEC-2: org_admin revokes passkey from /profile, list becomes empty, and session step-up is invalidated", async () => {
      assert.ok(registeredPasskeyId, "Passkey must be registered before revocation");
      await adminPage.goto(`${BASE}/profile`);
      const row = adminPage.getByTestId(`passkey-row-${registeredPasskeyId}`);
      await row.waitFor();
      const rowText = await row.innerText();
      assert.ok(!rowText.includes("Chưa sử dụng"), `Expected lastUsedAt after step-up, got: ${rowText}`);

      await adminPage.getByTestId(`delete-passkey-${registeredPasskeyId}`).click();
      const dialog = adminPage.getByRole("dialog");
      await dialog.waitFor();

      const delStepVerifyPromise = adminPage.waitForResponse(
        (res) => res.request().method() === "POST" && new URL(res.url()).pathname === "/auth/step-up/verify",
      );
      const delResPromise = adminPage.waitForResponse(
        (res) =>
          res.request().method() === "DELETE" &&
          new URL(res.url()).pathname === `/auth/passkeys/${registeredPasskeyId}`,
      );

      await dialog.getByRole("button", { name: "Xoá passkey" }).click();

      const delStepVerifyRes = await delStepVerifyPromise;
      assert.equal(delStepVerifyRes.status(), 200, "step-up/verify before delete must return 200");
      const delRes = await delResPromise;
      assert.equal(delRes.status(), 200, "DELETE /auth/passkeys/:id must return 200");

      await adminPage.getByTestId("passkeys-notice").filter({ hasText: "Đã xoá passkey." }).waitFor();
      assert.equal(await adminPage.getByTestId(`passkey-row-${registeredPasskeyId}`).count(), 0);
      await adminPage.getByTestId("passkeys-empty").waitFor();

      // Reload /profile to confirm revocation persisted
      await adminPage.reload();
      await adminPage.getByTestId("passkeys-empty").waitFor();
      assert.equal(await adminPage.getByTestId(`passkey-row-${registeredPasskeyId}`).count(), 0);
      registeredPasskeyId = null;

      // Active step-up on the session must be cleared after revoking the passkey used for step-up
      const postRevokeRes = await adminPage.evaluate(
        async ({ base, slug }) => {
          const r = await fetch(`/api/provider-accounts/${slug}/usage-mode`, {
            method: "PUT",
            headers: { "Content-Type": "application/json", Origin: base },
            body: JSON.stringify({ usageMode: "assisted" }),
          });
          return { status: r.status, text: await r.text() };
        },
        { base: BASE, slug: providerAccountSlug },
      );
      assert.equal(postRevokeRes.status, 403);
      assert.ok(
        postRevokeRes.text.includes("step_up_required"),
        `Expected step_up_required after passkey revocation, got: ${postRevokeRes.text}`,
      );
    });
  } finally {
    if (registeredPasskeyId && UUID_RE.test(registeredPasskeyId) && process.env.DATABASE_URL) {
      try {
        execFileSync("psql", [
          "-w",
          "-X",
          "-q",
          "-v",
          "ON_ERROR_STOP=1",
          "-d",
          process.env.DATABASE_URL,
          "-c",
          `UPDATE webauthn_credentials SET revoked_at = now() WHERE id = '${registeredPasskeyId}' AND revoked_at IS NULL`,
        ]);
      } catch {
        // Best-effort cleanup if a previous step failed
      }
    }
    if (adminCtx) {
      await adminCtx.request
        .post(`${BASE}/api/provider-accounts/${providerAccountSlug}/archive`, { headers: { Origin: BASE } })
        .catch(() => {});
    }
    if (cdp && authenticatorId) {
      await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId }).catch(() => {});
      await cdp.send("WebAuthn.disable").catch(() => {});
    }
    await browser.close();
  }

  console.log(results.join("\n"));
  const failed = results.filter((r) => r.startsWith("FAIL")).length;
  console.log(`---\npassed=${results.length - failed} failed=${failed}`);
  process.exit(failed ? 1 : 0);
})();
