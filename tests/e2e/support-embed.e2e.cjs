/**
 * P8-02B — browser E2E for Support Widget /embed, dynamic CSP frame-ancestors, SDK postMessage, and storage isolation:
 * (a) Allowed host origin embeds /embed via @aidevteam/support-sdk -> handshake succeeds, sends message, sees fixed system reply, reloads messages;
 * (b) Disallowed host origin is blocked by dynamic CSP frame-ancestors;
 * (c) SUPPORT_GATEWAY_ENABLED=false returns 404 on both API frame-policy and web /embed (with frame-ancestors 'none');
 * (d) Non-/embed pages retain X-Frame-Options: DENY and frame-ancestors 'none'; /embed omits X-Frame-Options;
 * (e) No tokens or data written to localStorage, sessionStorage, or cookies on Control Center origin.
 * Fake data only. See tests/e2e/README.md.
 */
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { createHmac, randomBytes } = require("node:crypto");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const BASE = process.env.BASE_URL;
const ROOT = path.resolve(__dirname, "../..");
const SDK_PATH = path.join(ROOT, "packages/support-sdk/dist/index.js");
const FAKE_SECRET = process.env.AIDEV_SECRET_SUPPORT_E2E;
const COOKIE = "__Host-cc_session";

function signIdentityToken(payload, secret) {
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sigB64 = createHmac("sha256", secret).update(payloadB64, "utf8").digest("base64url");
  return `${payloadB64}.${sigB64}`;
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

function startStaticHostServer(sdkCode) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, "http://127.0.0.1");
      if (url.pathname === "/sdk.js") {
        res.writeHead(200, { "content-type": "application/javascript; charset=utf-8" });
        res.end(sdkCode);
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html>
<html lang="vi">
<head><meta charset="utf-8"><title>Host App</title></head>
<body>
  <h1>Host App</h1>
  <div id="widget-root"></div>
  <script type="module">
    import { mountSupportWidget } from "/sdk.js";
    window.__sdkReady = false;
    window.__sdkEvents = [];
    const params = new URLSearchParams(window.location.search);
    const baseUrl = params.get("baseUrl");
    const pk = params.get("pk");
    const token = params.get("token") || undefined;
    window.__widgetHandle = mountSupportWidget({
      baseUrl,
      publishableKeyId: pk,
      container: document.getElementById("widget-root"),
      getIdentityToken: token ? () => token : undefined,
      releaseVersion: "1.4.0",
      onReady: (ev) => {
        window.__sdkReady = true;
        window.__sdkEvents.push(ev);
      },
      onError: (ev) => {
        window.__sdkEvents.push(ev);
      },
    });
  </script>
</body>
</html>`);
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, origin: `http://127.0.0.1:${addr.port}` });
    });
  });
}

(async () => {
  assert.ok(BASE, "BASE_URL is required");
  assert.ok(FAKE_SECRET, "AIDEV_SECRET_SUPPORT_E2E is required");
  const sdkCode = fs.readFileSync(SDK_PATH, "utf-8");

  const allowedHost = await startStaticHostServer(sdkCode);
  const blockedHost = await startStaticHostServer(sdkCode);
  const browser = await chromium.launch();
  const results = [];
  const step = async (name, fn) => {
    try {
      await fn();
      results.push(`PASS  ${name}`);
    } catch (e) {
      results.push(`FAIL  ${name}: ${e.message.split("\n")[0]}`);
    }
  };

  let publishableKeyId = "";
  let productId = "";
  let productSlug = "";

  try {
    await step("seed support product and environment via Control Center admin API", async () => {
      const headers = {
        "content-type": "application/json",
        origin: BASE,
        cookie: `${COOKIE}=${process.env.ADMIN_TOKEN}`,
      };
      const slug = `e2e-support-${Date.now().toString(36)}`;
      const projRes = await fetch(`${BASE}/api/projects`, {
        method: "POST",
        headers,
        body: JSON.stringify({ slug, name: "E2E Support Product" }),
      });
      assert.equal(projRes.status, 201);

      const prodRes = await fetch(`${BASE}/api/projects/${slug}/support-product`, {
        method: "POST",
        headers,
        body: JSON.stringify({ product_slug: slug, display_name: "E2E Support" }),
      });
      assert.equal(prodRes.status, 201);
      const prodData = await prodRes.json();
      productId = prodData.id;
      productSlug = prodData.product_slug;
      assert.ok(productId);
      assert.ok(productSlug);

      const envRes = await fetch(`${BASE}/api/projects/${slug}/support-product/environments`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          environment: "staging",
          allowed_origins: [allowedHost.origin],
          identity_verification_secret_ref: "env:AIDEV_SECRET_SUPPORT_E2E",
        }),
      });
      assert.equal(envRes.status, 201);
      const envData = await envRes.json();
      publishableKeyId = envData.publishable_key_id;
      assert.match(publishableKeyId, /^pk_stg_/);

      const relRes = await fetch(`${BASE}/api/projects/${slug}/support-product/environments/staging/releases`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          release_version: "1.4.0",
          target_sha: "0".repeat(40),
          deployed_at: "2026-12-07T08:00:00Z",
        }),
      });
      assert.equal(relRes.status, 201);
    });

    await step("verify response headers: /embed uses dynamic frame-ancestors without X-Frame-Options, /login keeps DENY", async () => {
      const embedRes = await fetch(`${BASE}/embed?publishable_key_id=${encodeURIComponent(publishableKeyId)}`);
      assert.equal(embedRes.status, 200);
      assert.equal(embedRes.headers.get("x-frame-options"), null);
      const embedCsp = embedRes.headers.get("content-security-policy") || "";
      assert.ok(embedCsp.includes(`frame-ancestors ${allowedHost.origin}`));
      assert.ok(!embedCsp.includes("unsafe-inline"));

      const loginRes = await fetch(`${BASE}/login`);
      assert.equal(loginRes.status, 200);
      assert.equal(loginRes.headers.get("x-frame-options"), "DENY");
      const loginCsp = loginRes.headers.get("content-security-policy") || "";
      assert.ok(loginCsp.includes("frame-ancestors 'none'"));
    });

    const anonCtx = await browser.newContext();
    const hostPage = await anonCtx.newPage();
    let alerted = false;
    hostPage.on("dialog", async (d) => {
      alerted = true;
      await d.dismiss();
    });

    await step("allowed host embeds /embed via SDK, completes handshake, sends chat message, sees system reply, and reloads", async () => {
      const now = Math.floor(Date.now() / 1000);
      const prodSlug = await (async () => {
        const res = await fetch(`${BASE}/api/support/products`, {
          headers: { cookie: `${COOKIE}=${process.env.ADMIN_TOKEN}` },
        });
        const list = await res.json();
        return list.items.find((p) => p.display_name === "E2E Support").product_slug;
      })();

      const identityToken = signIdentityToken(
        {
          v: 1,
          product: prodSlug,
          env: "staging",
          sub: "usr_e2e_001",
          tenant: "a1".repeat(32),
          iat: now - 10,
          exp: now + 300,
          nonce: `e2e_nonce_${randomBytes(12).toString("hex")}`,
        },
        FAKE_SECRET,
      );

      const hostUrl = `${allowedHost.origin}/?baseUrl=${encodeURIComponent(BASE)}&pk=${encodeURIComponent(publishableKeyId)}&token=${encodeURIComponent(identityToken)}`;
      await hostPage.goto(hostUrl);
      await hostPage.waitForFunction(() => globalThis.window.__sdkReady === true, null, { timeout: 15000 });

      const sdkEvents = await hostPage.evaluate(() => globalThis.window.__sdkEvents);
      assert.deepEqual(sdkEvents, [{ type: "aidev-support:ready", code: "ok" }]);

      const frame = hostPage.frameLocator("#widget-root iframe");
      await frame.getByRole("heading", { name: "Hỗ trợ sản phẩm" }).waitFor();

      const input = frame.getByLabel("Tin nhắn hỗ trợ");
      await input.fill("Học viên Test 01 cần hỗ trợ <img src=x onerror=alert(1)>");
      await frame.getByRole("button", { name: "Gửi" }).click();

      await frame.getByTestId("embed-message-end_user").waitFor();
      await frame.getByTestId("embed-message-system").waitFor();
      const userText = await frame.getByTestId("embed-message-end_user").innerText();
      assert.ok(userText.includes("<img src=x onerror=alert(1)>"));
      assert.equal(await frame.getByTestId("embed-message-end_user").locator("img").count(), 0);
      assert.equal(alerted, false);

      const sysText = await frame.getByTestId("embed-message-system").innerText();
      assert.ok(sysText.includes("Đã nhận, cảm ơn bạn đã liên hệ"));

      await frame.getByRole("button", { name: "Tải lại" }).click();
      await frame.getByTestId("embed-message-system").waitFor();
    });

    await step("no token or data written to localStorage, sessionStorage, or cookies on Control Center origin", async () => {
      const checkPage = await anonCtx.newPage();
      await checkPage.goto(`${BASE}/login`);
      const storageState = await checkPage.evaluate(() => ({
        localCount: globalThis.window.localStorage.length,
        sessionCount: globalThis.window.sessionStorage.length,
        docCookie: globalThis.document.cookie,
      }));
      assert.equal(storageState.localCount, 0);
      assert.equal(storageState.sessionCount, 0);
      assert.equal(storageState.docCookie, "");
      const ctxCookies = await anonCtx.cookies(BASE);
      assert.equal(ctxCookies.length, 0);
      await checkPage.close();
    });

    await step("disallowed host origin is blocked by CSP frame-ancestors", async () => {
      const blockedPage = await anonCtx.newPage();
      const hostUrl = `${blockedHost.origin}/?baseUrl=${encodeURIComponent(BASE)}&pk=${encodeURIComponent(publishableKeyId)}`;
      await blockedPage.goto(hostUrl);
      await blockedPage.locator("#widget-root iframe").waitFor();
      await blockedPage.waitForTimeout(1500);

      const readyState = await blockedPage.evaluate(() => globalThis.window.__sdkReady);
      assert.equal(readyState, false);
      const committedEmbedFrames = blockedPage
        .frames()
        .filter((f) => f !== blockedPage.mainFrame() && f.url().startsWith(BASE));
      assert.equal(committedEmbedFrames.length, 0);
      assert.equal(
        await blockedPage.frameLocator("#widget-root iframe").getByRole("heading", { name: "Hỗ trợ sản phẩm" }).count(),
        0,
      );
      await blockedPage.close();
    });

    await step("org_admin publishes status feedback to widget and end user receives plain-text system message", async () => {
      const now = Math.floor(Date.now() / 1000);
      const identityToken = signIdentityToken(
        {
          v: 1,
          product: productSlug,
          env: "staging",
          sub: "usr_e2e_002",
          tenant: "a1".repeat(32),
          iat: now - 10,
          exp: now + 300,
          nonce: `e2e_pub_${randomBytes(12).toString("hex")}`,
        },
        FAKE_SECRET,
      );

      const hsRes = await fetch(`${BASE}/api/support/embed/handshake`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          publishable_key_id: publishableKeyId,
          host_origin: allowedHost.origin,
          sdk_version: "1.0.0",
          release_version: "1.4.0",
          identity_token: identityToken,
        }),
      });
      assert.equal(hsRes.status, 200, `handshake: ${hsRes.status}`);
      const hsData = await hsRes.json();
      const conversationToken = hsData.conversation_token;
      assert.ok(conversationToken);

      const tkRes = await fetch(`${BASE}/api/support/embed/tickets`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${conversationToken}`,
        },
        body: JSON.stringify({
          kind: "bug",
          title: "Lỗi đồng bộ widget <script>alert(1)</script>",
          description: "Test User 01 báo lỗi hiển thị trạng thái.",
          evidence: { page: "/dashboard" },
          evidence_consent: true,
        }),
      });
      assert.equal(tkRes.status, 201, `create ticket: ${tkRes.status}`);
      const tkData = await tkRes.json();
      const ticketId = tkData.id;
      assert.ok(ticketId);

      const beforeMsgsRes = await fetch(`${BASE}/api/support/embed/messages`, {
        headers: { authorization: `Bearer ${conversationToken}` },
      });
      assert.equal(beforeMsgsRes.status, 200);
      const beforeMsgs = await beforeMsgsRes.json();
      const beforeCount = beforeMsgs.items.length;

      const adminCtx = await contextFor(browser, process.env.ADMIN_TOKEN);
      try {
        const adminPage = await adminCtx.newPage();
        await adminPage.goto(`${BASE}/support/${encodeURIComponent(productSlug)}/tickets/${encodeURIComponent(ticketId)}`);

        const panel = adminPage.getByTestId("ticket-status-feedback-panel");
        await panel.waitFor();

        const blockedCount = await panel.getByTestId("status-feedback-blocked-list").count();
        if (blockedCount > 0) {
          assert.equal(await panel.getByTestId("status-feedback-publish-btn").count(), 0);
        } else {
          const draftSubject = (await panel.getByTestId("status-feedback-subject").innerText()).trim();
          assert.ok(draftSubject.length > 0);

          await panel.getByTestId("status-feedback-publish-btn").click();
          await panel.getByTestId("status-feedback-publish-confirm").waitFor();
          await panel.getByTestId("status-feedback-confirm-publish-btn").click();

          const publishedInfo = panel.getByTestId("status-feedback-published-info");
          await publishedInfo.waitFor();
          const infoText = await publishedInfo.innerText();
          assert.match(infoText, /Đã gửi vào widget lúc/);
          assert.match(infoText, /bởi GitHub ID \d+/);

          const afterMsgsRes = await fetch(`${BASE}/api/support/embed/messages`, {
            headers: { authorization: `Bearer ${conversationToken}` },
          });
          assert.equal(afterMsgsRes.status, 200);
          const afterMsgs = await afterMsgsRes.json();
          assert.equal(afterMsgs.items.length, beforeCount + 1);

          const newMsg = afterMsgs.items[afterMsgs.items.length - 1];
          assert.equal(newMsg.role, "system");
          assert.ok(newMsg.body.startsWith(draftSubject), "published message must start with draft subject");
          assert.ok(!newMsg.body.includes("<script>"), "published message must be plain text");
        }
      } finally {
        await adminCtx.close();
      }

      const draftRes = await fetch(
        `${BASE}/api/support/products/${encodeURIComponent(productId)}/tickets/${encodeURIComponent(ticketId)}/status-feedback?locale=vi`,
        {
          headers: { cookie: `${COOKIE}=${process.env.ADMIN_TOKEN}` },
        },
      );
      assert.equal(draftRes.status, 200);
      const draftData = await draftRes.json();

      const wrongSha = draftData.draftSha256 === "0".repeat(64) ? "1".repeat(64) : "0".repeat(64);
      const conflictRes = await fetch(
        `${BASE}/api/support/products/${encodeURIComponent(productId)}/tickets/${encodeURIComponent(ticketId)}/status-feedback/publish`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: BASE,
            cookie: `${COOKIE}=${process.env.ADMIN_TOKEN}`,
          },
          body: JSON.stringify({
            locale: "vi",
            messageKind: draftData.messageKind,
            expectedDraftSha256: wrongSha,
          }),
        },
      );
      assert.equal(conflictRes.status, 409, `expected 409 on stale draftSha256, got ${conflictRes.status}`);

      assert.ok(process.env.VIEWER_TOKEN, "VIEWER_TOKEN is required");
      const viewerRes = await fetch(
        `${BASE}/api/support/products/${encodeURIComponent(productId)}/tickets/${encodeURIComponent(ticketId)}/status-feedback/publish`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: BASE,
            cookie: `${COOKIE}=${process.env.VIEWER_TOKEN}`,
          },
          body: JSON.stringify({
            locale: "vi",
            messageKind: draftData.messageKind,
            expectedDraftSha256: draftData.draftSha256,
          }),
        },
      );
      assert.equal(viewerRes.status, 403, `expected 403 for viewer, got ${viewerRes.status}`);
    });

    await step("SUPPORT_GATEWAY_ENABLED=false returns 404 on API frame-policy and web /embed", async () => {
      const offApiPort = 3913;
      const offWebPort = 3912;
      const offApi = spawn("node", ["dist/main.js"], {
        cwd: path.join(ROOT, "apps/api"),
        env: {
          ...process.env,
          PORT: String(offApiPort),
          PUBLIC_BASE_URL: BASE,
          GITHUB_OAUTH_CLIENT_ID: "Iv1.e2efakeclient",
          GITHUB_OAUTH_CLIENT_SECRET: "fake-secret-e2e-only-0000000",
          TRUSTED_PROXY_IPS: "127.0.0.1",
          SUPPORT_GATEWAY_ENABLED: "false",
        },
        stdio: "ignore",
      });
      const offWeb = spawn("node", ["apps/web/server.js"], {
        cwd: path.join(ROOT, "apps/web/.next/standalone"),
        env: {
          ...process.env,
          PORT: String(offWebPort),
          HOSTNAME: "127.0.0.1",
          API_INTERNAL_URL: `http://127.0.0.1:${offApiPort}`,
        },
        stdio: "ignore",
      });

      try {
        for (let i = 0; i < 30; i++) {
          try {
            const [r1, r2] = await Promise.all([
              fetch(`http://127.0.0.1:${offApiPort}/health/ready`),
              fetch(`http://127.0.0.1:${offWebPort}/health`),
            ]);
            if (r1.ok && r2.ok) break;
          } catch {
            // Servers still starting up
          }
          await new Promise((r) => setTimeout(r, 300));
        }

        const apiRes = await fetch(
          `http://127.0.0.1:${offApiPort}/support/embed/frame-policy?publishable_key_id=${encodeURIComponent(publishableKeyId)}`,
        );
        assert.equal(apiRes.status, 404);

        const webRes = await fetch(
          `http://127.0.0.1:${offWebPort}/embed?publishable_key_id=${encodeURIComponent(publishableKeyId)}`,
        );
        assert.equal(webRes.status, 404);
        assert.equal(webRes.headers.get("x-frame-options"), null);
        assert.ok((webRes.headers.get("content-security-policy") || "").includes("frame-ancestors 'none'"));
      } finally {
        offApi.kill();
        offWeb.kill();
      }
    });
  } finally {
    await browser.close();
    allowedHost.server.close();
    blockedHost.server.close();
  }

  for (const r of results) console.log(r);
  const failed = results.filter((r) => r.startsWith("FAIL"));
  if (failed.length > 0) process.exit(1);
})();
