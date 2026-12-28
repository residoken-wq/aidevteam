import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { DEFAULT_PROJECT_MEMBER_GITHUB_USER_ID, seedDemoVars } from "./seed-demo-vars.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
const realFetch = globalThis.fetch;

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function installFakeApi() {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const pathname = new URL(url).pathname;
    const body = init?.body ? JSON.parse(init.body) : null;
    calls.push({ method: init?.method, pathname, body, headers: init?.headers ?? {} });
    if (pathname === "/api/projects/example-project/tasks") return jsonResponse(201, { number: 7 });
    if (pathname.endsWith("/transitions")) return jsonResponse(200, {});
    if (pathname === "/api/workers") return jsonResponse(409, {});
    if (pathname.endsWith("/dispatch")) return jsonResponse(201, { id: "00000000-0000-0000-0000-0000000000a1" });
    if (pathname === "/api/projects/example-project/support-product") return jsonResponse(201, {});
    if (pathname.endsWith("/support-product/environments")) return jsonResponse(201, { publishable_key_id: "pk_test_demo" });
    if (pathname.endsWith("/releases")) return jsonResponse(201, {});
    if (pathname === "/api/support/embed/handshake") return jsonResponse(200, { conversation_token: "conv-test" });
    if (pathname === "/api/support/embed/tickets") return jsonResponse(201, { id: "00000000-0000-0000-0000-0000000000b2" });
    if (pathname === "/api/provider-accounts") return jsonResponse(409, { message: "provider_account_slug_taken" });
    if (pathname === "/api/projects/example-project/members") return jsonResponse(200, { changed: true });
    return jsonResponse(500, { message: `unexpected ${pathname}` });
  };
  return calls;
}

describe("seed-demo-vars (P9-03E)", () => {
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("seeds a fake provider account and assigns the fake project member, tolerating an existing account", async () => {
    const calls = installFakeApi();
    const vars = await seedDemoVars({
      baseUrl: "http://127.0.0.1:3910",
      adminToken: "fake-admin-token",
      supportSecret: "fake-support-secret",
    });
    assert.deepEqual(vars, {
      taskNumber: "7",
      runId: "00000000-0000-0000-0000-0000000000a1",
      productSlug: "example-product",
      ticketId: "00000000-0000-0000-0000-0000000000b2",
    });

    const provider = calls.find((c) => c.pathname === "/api/provider-accounts");
    assert.ok(provider, "provider account must be created");
    assert.equal(provider.body.provider, "anthropic");
    assert.match(provider.body.slug, /^demo-/);
    assert.equal(Object.hasOwn(provider.body, "secretRef"), false);
    assert.equal(Object.hasOwn(provider.body, "apiKey"), false);

    const member = calls.find((c) => c.pathname === "/api/projects/example-project/members");
    assert.deepEqual(member.body, { githubUserId: DEFAULT_PROJECT_MEMBER_GITHUB_USER_ID, access: "read" });
    assert.equal(DEFAULT_PROJECT_MEMBER_GITHUB_USER_ID, 900000006);
  });

  it("rejects an invalid project member id before calling the API", async () => {
    const calls = installFakeApi();
    await assert.rejects(
      seedDemoVars({
        baseUrl: "http://127.0.0.1:3910",
        adminToken: "fake-admin-token",
        supportSecret: "fake-support-secret",
        projectMemberGithubUserId: Number("abc"),
      }),
      /Invalid project member GitHub user id/,
    );
    assert.equal(calls.length, 0);
  });

  it("demo release manifest fixture is fake data for example-project", () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(ROOT, "scripts/doc-capture/demo-release-manifest.json"), "utf8"),
    );
    assert.equal(manifest.project_slug, "example-project");
    assert.match(manifest.target_sha, /^1{40}$/);
    assert.match(manifest.images[0].ref, /^ghcr\.io\/example-org\//);
  });

  it("seed_demo_v1.json targets /support/<project slug>, never the support product slug", () => {
    const plan = JSON.parse(
      fs.readFileSync(path.join(ROOT, "docs/operations/capture-plans/seed_demo_v1.json"), "utf8"),
    );
    const supportRoutes = plan.steps.map((s) => s.route).filter((r) => r.startsWith("/support/"));
    assert.equal(supportRoutes.length, 4);
    for (const r of supportRoutes) {
      assert.match(r, /^\/support\/example-project(\/|$)/);
      assert.doesNotMatch(r, /productSlug|example-product/);
    }
  });
});
