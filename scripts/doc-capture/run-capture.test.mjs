import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  APPROVED_ALLOWED_ROUTES,
  APPROVED_SENSITIVE_ROUTES,
  ArgumentError,
  SafetyError,
  defaultLoadPlaywright,
  isRouteSensitive,
  loadDocCaptureContracts,
  parseArgs,
  runCapture,
  substituteRouteVars,
  validateAndEvaluatePlan,
  validateLocalBaseUrl,
  verifyNavigation,
  verifyStepMaskCount,
} from "./run-capture.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");

const FAKE_VERSION = "9.9.1";
const FAKE_SHA = "a".repeat(40);
const RELEASE_ARGS = ["--release-version", FAKE_VERSION, "--release-sha", FAKE_SHA];

const tempDirs = [];

function makeScratchDir(prefix = "p903b-") {
  const base = path.join(ROOT, ".tmp-test-p903b");
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const base = path.join(ROOT, ".tmp-test-p903b");
  if (fs.existsSync(base) && fs.readdirSync(base).length === 0) {
    fs.rmdirSync(base);
  }
});

function makeBufferStream() {
  let out = "";
  return {
    stream: {
      write(chunk) {
        out += String(chunk);
      },
    },
    read: () => out,
  };
}

describe("doc-capture runner (P9-03B)", () => {
  it("1. parses valid CLI args and rejects missing or forbidden args", () => {
    const parsed = parseArgs([
      "--plan",
      "docs/operations/capture-plans/seed_demo_v1.json",
      "--base-url",
      "http://localhost:3910",
      "--out",
      ".tmp-out",
      "--session-cookie-from-env",
      "ADMIN_TOKEN",
      ...RELEASE_ARGS,
    ]);
    assert.equal(parsed.plan, "docs/operations/capture-plans/seed_demo_v1.json");
    assert.equal(parsed.baseUrl, "http://localhost:3910");
    assert.equal(parsed.out, ".tmp-out");
    assert.equal(parsed.sessionCookieFromEnv, "ADMIN_TOKEN");

    assert.throws(() => parseArgs(["--plan", "a.json", "--base-url", "http://localhost:3910", ...RELEASE_ARGS]), ArgumentError);
    assert.throws(
      () => parseArgs(["--plan", "a.json", "--base-url", "http://localhost:3910", "--out", "o", ...RELEASE_ARGS, "--password", "x"]),
      ArgumentError,
    );
    assert.throws(
      () =>
        parseArgs([
          "--plan",
          "a.json",
          "--base-url",
          "http://localhost:3910",
          "--out",
          "o",
          ...RELEASE_ARGS,
          "--session-cookie-from-env",
          "bad-name",
        ]),
      ArgumentError,
    );
  });

  it("2. validates --base-url strictly to http://localhost or http://127.0.0.1", () => {
    assert.equal(validateLocalBaseUrl("http://localhost:3910"), "http://localhost:3910");
    assert.equal(validateLocalBaseUrl("http://127.0.0.1:3910/"), "http://127.0.0.1:3910");
    assert.equal(validateLocalBaseUrl("http://localhost"), "http://localhost");

    assert.throws(() => validateLocalBaseUrl("https://localhost:3910"), ArgumentError);
    assert.throws(() => validateLocalBaseUrl("http://example.com"), ArgumentError);
    assert.throws(() => validateLocalBaseUrl("http://127.0.0.1:3910/dashboard"), ArgumentError);
    assert.throws(() => validateLocalBaseUrl("http://user:pass@localhost:3910"), ArgumentError);
    assert.throws(() => validateLocalBaseUrl("http://localhost:3910?foo=bar"), ArgumentError);
  });

  it("3. validates seed_demo_v1.json against DocCapturePlanSchema and evaluateCapturePlanSafety", async () => {
    const contracts = await loadDocCaptureContracts(ROOT);
    const planPath = path.join(ROOT, "docs/operations/capture-plans/seed_demo_v1.json");
    const rawPlan = JSON.parse(fs.readFileSync(planPath, "utf8"));
    const substituted = substituteRouteVars(rawPlan, {
      taskNumber: "1",
      runId: "00000000-0000-0000-0000-000000000001",
      productSlug: "example-product",
      ticketId: "00000000-0000-0000-0000-000000000001",
    });

    const result = validateAndEvaluatePlan(substituted, contracts, {
      allowedRoutes: APPROVED_ALLOWED_ROUTES,
      sensitiveRoutes: APPROVED_SENSITIVE_ROUTES,
    });

    assert.equal(result.safety.ok, true);
    assert.equal(result.safety.requiresHuman, true);
    assert.match(result.digest, /^sha256:[0-9a-f]{64}$/);
    assert.ok(result.plan.steps.length >= 30);
  });

  it("4. rejects unsafe plans (login route, unmasked sensitive route, non-demo dataset)", async () => {
    const contracts = await loadDocCaptureContracts(ROOT);
    const basePlan = {
      plan_id: "bad-plan",
      release_version: "0.1.0",
      dataset: "seed_demo_v1",
      viewport: { width: 1280, height: 800 },
      steps: [{ id: "step-1", route: "/login", action: "visit", capture: "screenshot", masks: [] }],
    };

    assert.throws(() => validateAndEvaluatePlan(basePlan, contracts), SafetyError);

    const unmaskedSensitive = {
      ...basePlan,
      steps: [{ id: "step-1", route: "/audit", action: "visit", capture: "screenshot", masks: [] }],
    };
    assert.throws(() => validateAndEvaluatePlan(unmaskedSensitive, contracts), SafetyError);

    const wrongDataset = {
      ...basePlan,
      dataset: "prod_live",
      steps: [{ id: "step-1", route: "/dashboard", action: "visit", capture: "screenshot", masks: [] }],
    };
    assert.throws(() => validateAndEvaluatePlan(wrongDataset, contracts), SafetyError);
  });

  it("5. enforces verifyStepMaskCount fail-closed on sensitive routes", () => {
    assert.equal(isRouteSensitive("/audit"), true);
    assert.equal(isRouteSensitive("/projects/example-project/members"), true);
    assert.equal(isRouteSensitive("/support/example-product/tickets/1"), true);
    assert.equal(isRouteSensitive("/dashboard"), false);

    assert.equal(verifyStepMaskCount({ isSensitive: true, capture: "screenshot", maskCount: 0 }).ok, false);
    assert.equal(verifyStepMaskCount({ isSensitive: true, capture: "screenshot", maskCount: 2 }).ok, true);
    assert.equal(verifyStepMaskCount({ isSensitive: false, capture: "screenshot", maskCount: 0 }).ok, true);
    assert.equal(verifyStepMaskCount({ isSensitive: true, capture: "none", maskCount: 0 }).ok, true);
  });

  it("6. runCapture exits 2 on bad base-url, 3 on unsafe plan, and 1 on non-empty --out without launching browser", async () => {
    const scratch = makeScratchDir();
    const outDir = path.join(scratch, "out");
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, "existing.txt"), "keep", "utf8");

    const badPlanPath = path.join(scratch, "bad-plan.json");
    fs.writeFileSync(
      badPlanPath,
      JSON.stringify({
        plan_id: "bad-plan",
        release_version: "0.1.0",
        dataset: "seed_demo_v1",
        viewport: { width: 1280, height: 800 },
        steps: [{ id: "bad", route: "/api/health", action: "visit", capture: "screenshot", masks: [] }],
      }),
      "utf8",
    );

    let browserLaunched = false;
    const mockPlaywright = async () => {
      browserLaunched = true;
      return {};
    };

    const stderr1 = makeBufferStream();
    const codeUrl = await runCapture(
      ["--plan", badPlanPath, "--base-url", "https://evil.example.com", "--out", path.join(scratch, "new-out"), ...RELEASE_ARGS],
      { repoRoot: ROOT, stderr: stderr1.stream, loadPlaywright: mockPlaywright },
    );
    assert.equal(codeUrl, 2);
    assert.equal(browserLaunched, false);

    const stderr2 = makeBufferStream();
    const codeOut = await runCapture(
      ["--plan", badPlanPath, "--base-url", "http://127.0.0.1:3910", "--out", outDir, ...RELEASE_ARGS],
      { repoRoot: ROOT, stderr: stderr2.stream, loadPlaywright: mockPlaywright },
    );
    assert.equal(codeOut, 1);
    assert.equal(browserLaunched, false);

    const stderr3 = makeBufferStream();
    const codeSafety = await runCapture(
      ["--plan", badPlanPath, "--base-url", "http://127.0.0.1:3910", "--out", path.join(scratch, "empty-out"), ...RELEASE_ARGS],
      { repoRoot: ROOT, stderr: stderr3.stream, loadPlaywright: mockPlaywright },
    );
    assert.equal(codeSafety, 3);
    assert.equal(browserLaunched, false);
  });

  it("7. runCapture fails closed (exit 4) when sensitive mask_count is 0 and deletes unmasked PNG; writes manifest.json on success (exit 0)", async () => {
    const scratch = makeScratchDir();
    const planPath = path.join(scratch, "plan.json");
    fs.writeFileSync(
      planPath,
      JSON.stringify({
        plan_id: "mini-plan",
        release_version: "0.1.0",
        dataset: "seed_demo_v1",
        viewport: { width: 1280, height: 800 },
        steps: [
          { id: "dash", route: "/dashboard", action: "visit", capture: "screenshot", masks: [] },
          { id: "audit", route: "/audit", action: "visit", capture: "screenshot", masks: ["[data-capture-mask]"] },
        ],
      }),
      "utf8",
    );

    const makeMockPlaywright = (maskCountForAudit) => async () => ({
      chromium: {
        launch: async () => ({
          newContext: async () => ({
            addCookies: async () => {},
            newPage: async () => {
              let currentUrl = "about:blank";
              return {
                url: () => currentUrl,
                goto: async (u) => {
                  currentUrl = u;
                  return { status: () => 200 };
                },
                waitForLoadState: async () => {},
                locator: () => ({
                  count: async () => (currentUrl.endsWith("/audit") ? maskCountForAudit : 0),
                }),
                screenshot: async ({ path: outPath }) => {
                  fs.writeFileSync(outPath, Buffer.from("fake-png-bytes"));
                },
              };
            },
          }),
          close: async () => {},
        }),
      },
    });

    // Fail-closed case: maskCount = 0 on /audit
    const failOut = path.join(scratch, "fail-out");
    const failStderr = makeBufferStream();
    const failCode = await runCapture(
      ["--plan", planPath, "--base-url", "http://localhost:3910", "--out", failOut, ...RELEASE_ARGS],
      { repoRoot: ROOT, stderr: failStderr.stream, loadPlaywright: makeMockPlaywright(0) },
    );
    assert.equal(failCode, 4);
    assert.equal(fs.existsSync(path.join(failOut, "audit.png")), false, "unmasked sensitive PNG must be deleted");
    assert.equal(fs.existsSync(path.join(failOut, "manifest.json")), false);

    // Success case: maskCount = 3 on /audit, with fake session cookie
    const okOut = path.join(scratch, "ok-out");
    const okStdout = makeBufferStream();
    const okStderr = makeBufferStream();
    const fakeSecretToken = "fake-session-token-never-log";
    const okCode = await runCapture(
      [
        "--plan",
        planPath,
        "--base-url",
        "http://localhost:3910",
        "--out",
        okOut,
        ...RELEASE_ARGS,
        "--session-cookie-from-env",
        "TEST_CAP_TOKEN",
      ],
      {
        repoRoot: ROOT,
        stdout: okStdout.stream,
        stderr: okStderr.stream,
        env: { TEST_CAP_TOKEN: fakeSecretToken },
        loadPlaywright: makeMockPlaywright(3),
      },
    );
    assert.equal(okCode, 0);
    const manifest = JSON.parse(fs.readFileSync(path.join(okOut, "manifest.json"), "utf8"));
    assert.equal(manifest.requiresHuman, true);
    // The plan says 0.1.0; the captured release is what the operator passed (P9-07C).
    assert.equal(manifest.release_version, FAKE_VERSION);
    assert.equal(manifest.release_sha, FAKE_SHA);
    assert.equal(manifest.release_source, "operator_supplied");
    assert.equal(manifest.release_verified, false);
    assert.equal(manifest.plan_declared_release_version, "0.1.0");
    assert.ok(manifest.files.every((f) => f.release_version === FAKE_VERSION && f.release_sha === FAKE_SHA));
    assert.match(okStderr.read(), /plan declares release_version 0\.1\.0; recording captured release 9\.9\.1/);
    assert.match(manifest.plan_digest, /^sha256:[0-9a-f]{64}$/);
    assert.equal(manifest.files.length, 2);
    assert.equal(manifest.files[0].step_id, "dash");
    assert.equal(manifest.files[0].mask_count, 0);
    assert.equal(manifest.files[1].step_id, "audit");
    assert.equal(manifest.files[1].mask_count, 3);
    assert.match(manifest.files[1].sha256, /^sha256:[0-9a-f]{64}$/);
    assert.equal(okStdout.read().includes(fakeSecretToken), false);
    assert.equal(okStderr.read().includes(fakeSecretToken), false);
  });

  it("8. verifyNavigation checks HTTP status and redirect targets cleanly", () => {
    assert.deepEqual(
      verifyNavigation({ route: "/dashboard", status: 200, finalPathname: "/dashboard" }),
      { ok: true },
    );

    const err404 = verifyNavigation({ route: "/runs/123", status: 404, finalPathname: "/runs/123" });
    assert.equal(err404.ok, false);
    assert.match(err404.reason, /\/runs\/123/);
    assert.match(err404.reason, /404/);

    const err500 = verifyNavigation({ route: "/dashboard", status: 500, finalPathname: "/dashboard" });
    assert.equal(err500.ok, false);
    assert.match(err500.reason, /\/dashboard/);
    assert.match(err500.reason, /500/);

    const errNull = verifyNavigation({ route: "/dashboard", status: null, finalPathname: "/dashboard" });
    assert.equal(errNull.ok, false);
    assert.match(errNull.reason, /\/dashboard/);
    assert.match(errNull.reason, /null/);

    const errLogin = verifyNavigation({ route: "/dashboard", status: 200, finalPathname: "/login" });
    assert.equal(errLogin.ok, false);
    assert.match(errLogin.reason, /session không hợp lệ/);

    const errLoginSub = verifyNavigation({ route: "/audit", status: 200, finalPathname: "/login/oauth" });
    assert.equal(errLoginSub.ok, false);
    assert.match(errLoginSub.reason, /session không hợp lệ/);

    const warnRedirect = verifyNavigation({ route: "/projects/example-project/tasks", status: 200, finalPathname: "/tasks" });
    assert.equal(warnRedirect.ok, true);
    assert.match(warnRedirect.warning, /\/projects\/example-project\/tasks/);
    assert.match(warnRedirect.warning, /\/tasks/);
  });

  it("9. runCapture fails closed (exit 4) on 404/null/login redirect and records same-origin redirect warning in manifest", async () => {
    const scratch = makeScratchDir();
    const planPath = path.join(scratch, "plan.json");
    fs.writeFileSync(
      planPath,
      JSON.stringify({
        plan_id: "nav-plan",
        release_version: "0.1.0",
        dataset: "seed_demo_v1",
        viewport: { width: 1280, height: 800 },
        steps: [{ id: "dash", route: "/dashboard", action: "visit", capture: "screenshot", masks: [] }],
      }),
      "utf8",
    );

    const makeMockPlaywright = (gotoHandler) => async () => ({
      chromium: {
        launch: async () => ({
          newContext: async () => ({
            addCookies: async () => {},
            newPage: async () => {
              let currentUrl = "about:blank";
              return {
                url: () => currentUrl,
                goto: async (u) => {
                  const res = await gotoHandler(u);
                  currentUrl = res.finalUrl ?? u;
                  return res.response;
                },
                waitForLoadState: async () => {},
                locator: () => ({ count: async () => 0 }),
                screenshot: async ({ path: outPath }) => {
                  fs.writeFileSync(outPath, Buffer.from("fake-png-bytes"));
                },
              };
            },
          }),
          close: async () => {},
        }),
      },
    });

    // 404 -> exit 4, no PNG, no manifest
    const out404 = path.join(scratch, "out-404");
    const stderr404 = makeBufferStream();
    const code404 = await runCapture(
      ["--plan", planPath, "--base-url", "http://localhost:3910", "--out", out404, ...RELEASE_ARGS],
      {
        repoRoot: ROOT,
        stderr: stderr404.stream,
        loadPlaywright: makeMockPlaywright(async () => ({ response: { status: () => 404 } })),
      },
    );
    assert.equal(code404, 4);
    assert.match(stderr404.read(), /404/);
    assert.equal(fs.existsSync(path.join(out404, "dash.png")), false);
    assert.equal(fs.existsSync(path.join(out404, "manifest.json")), false);

    // null response -> exit 4
    const outNull = path.join(scratch, "out-null");
    const codeNull = await runCapture(
      ["--plan", planPath, "--base-url", "http://localhost:3910", "--out", outNull, ...RELEASE_ARGS],
      {
        repoRoot: ROOT,
        stderr: makeBufferStream().stream,
        loadPlaywright: makeMockPlaywright(async () => ({ response: null })),
      },
    );
    assert.equal(codeNull, 4);

    // /login redirect -> exit 4
    const outLogin = path.join(scratch, "out-login");
    const stderrLogin = makeBufferStream();
    const codeLogin = await runCapture(
      ["--plan", planPath, "--base-url", "http://localhost:3910", "--out", outLogin, ...RELEASE_ARGS],
      {
        repoRoot: ROOT,
        stderr: stderrLogin.stream,
        loadPlaywright: makeMockPlaywright(async () => ({
          response: { status: () => 200 },
          finalUrl: "http://localhost:3910/login?next=%2Fdashboard",
        })),
      },
    );
    assert.equal(codeLogin, 4);
    assert.match(stderrLogin.read(), /session không hợp lệ/);

    // same-origin non-login redirect -> exit 0 + warning in manifest
    const outWarn = path.join(scratch, "out-warn");
    const codeWarn = await runCapture(
      ["--plan", planPath, "--base-url", "http://localhost:3910", "--out", outWarn, ...RELEASE_ARGS],
      {
        repoRoot: ROOT,
        stdout: makeBufferStream().stream,
        stderr: makeBufferStream().stream,
        loadPlaywright: makeMockPlaywright(async () => ({
          response: { status: () => 200 },
          finalUrl: "http://localhost:3910/projects",
        })),
      },
    );
    assert.equal(codeWarn, 0);
    const manifest = JSON.parse(fs.readFileSync(path.join(outWarn, "manifest.json"), "utf8"));
    assert.equal(manifest.warnings.length, 1);
    assert.match(manifest.warnings[0].warning, /\/projects/);
    assert.match(manifest.files[0].warning, /\/projects/);
  });

  it("10. parses --var name=value strictly and re-evaluates substituted routes via evaluateCapturePlanSafety", async () => {
    const parsed = parseArgs([
      "--plan",
      "p.json",
      "--base-url",
      "http://localhost:3910",
      "--out",
      "o",
      ...RELEASE_ARGS,
      "--var",
      "taskNumber=42",
      "--var",
      "runId=00000000-0000-0000-0000-000000000001",
    ]);
    assert.deepEqual(parsed.vars, {
      taskNumber: "42",
      runId: "00000000-0000-0000-0000-000000000001",
    });

    assert.throws(
      () => parseArgs(["--plan", "p.json", "--base-url", "http://localhost:3910", "--out", "o", ...RELEASE_ARGS, "--var", "taskNumber=../1"]),
      ArgumentError,
    );
    assert.throws(
      () => parseArgs(["--plan", "p.json", "--base-url", "http://localhost:3910", "--out", "o", ...RELEASE_ARGS, "--var", "taskNumber=a/b"]),
      ArgumentError,
    );
    assert.throws(
      () => parseArgs(["--plan", "p.json", "--base-url", "http://localhost:3910", "--out", "o", ...RELEASE_ARGS, "--var", "taskNumber="]),
      ArgumentError,
    );
    assert.throws(
      () => parseArgs(["--plan", "p.json", "--base-url", "http://localhost:3910", "--out", "o", ...RELEASE_ARGS, "--var", "noequals"]),
      ArgumentError,
    );

    const contracts = await loadDocCaptureContracts(ROOT);
    const templatePlan = {
      plan_id: "var-plan",
      release_version: "0.1.0",
      dataset: "seed_demo_v1",
      viewport: { width: 1280, height: 800 },
      steps: [{ id: "prod", route: "/support/{{productSlug}}", action: "visit", capture: "screenshot", masks: [] }],
    };

    // Forbidden keyword injected via --var must fail evaluateCapturePlanSafety
    const unsafeSubstituted = substituteRouteVars(templatePlan, { productSlug: "login" });
    assert.throws(() => validateAndEvaluatePlan(unsafeSubstituted, contracts), SafetyError);

    // Unresolved {{var}} must fail
    assert.throws(() => substituteRouteVars(templatePlan, {}), SafetyError);

    // Valid substitution passes
    const safeSubstituted = substituteRouteVars(templatePlan, { productSlug: "example-product" });
    const evaluated = validateAndEvaluatePlan(safeSubstituted, contracts);
    assert.equal(evaluated.plan.steps[0].route, "/support/example-product");
  });

  it("11. defaultLoadPlaywright falls back to NODE_PATH via createRequire when ESM import fails", async () => {
    const scratch = makeScratchDir();
    const emptyDir = path.join(scratch, "empty-modules");
    const globalModulesDir = path.join(scratch, "global-modules");
    const fakePkgDir = path.join(globalModulesDir, "playwright");
    fs.mkdirSync(emptyDir, { recursive: true });
    fs.mkdirSync(fakePkgDir, { recursive: true });
    fs.writeFileSync(
      path.join(fakePkgDir, "package.json"),
      JSON.stringify({ name: "playwright", version: "0.0.0-fake", main: "index.js" }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(fakePkgDir, "index.js"),
      [
        'const fs = require("node:fs");',
        "exports.chromium = {",
        "  launch: async () => ({",
        "    newContext: async () => ({",
        "      addCookies: async () => {},",
        "      newPage: async () => {",
        '        let currentUrl = "about:blank";',
        "        return {",
        "          url: () => currentUrl,",
        "          goto: async (u) => { currentUrl = u; return { status: () => 200 }; },",
        "          waitForLoadState: async () => {},",
        "          locator: () => ({ count: async () => 0 }),",
        '          screenshot: async ({ path: outPath }) => { fs.writeFileSync(outPath, Buffer.from("fake-png")); },',
        "        };",
        "      },",
        "    }),",
        "    close: async () => {},",
        "  }),",
        "};",
      ].join("\n"),
      "utf8",
    );

    // 1. Primary ESM import wins when available
    const primaryMod = { chromium: { marker: "primary" } };
    const loadedPrimary = await defaultLoadPlaywright({
      env: { NODE_PATH: globalModulesDir },
      importFn: async () => primaryMod,
    });
    assert.equal(loadedPrimary, primaryMod);

    // 2. Fallback resolves via NODE_PATH (multiple paths separated by path.delimiter)
    const failingImport = async () => {
      throw new Error("ERR_MODULE_NOT_FOUND");
    };
    const loadedFallback = await defaultLoadPlaywright({
      env: { NODE_PATH: `${emptyDir}${path.delimiter}${path.delimiter}${globalModulesDir}` },
      importFn: failingImport,
    });
    assert.equal(typeof loadedFallback.chromium?.launch, "function");

    // 3. Throws informative error when neither import nor NODE_PATH finds playwright
    await assert.rejects(
      () =>
        defaultLoadPlaywright({
          env: { NODE_PATH: emptyDir },
          importFn: failingImport,
        }),
      /Playwright is not available in this environment: ERR_MODULE_NOT_FOUND \(NODE_PATH fallback failed:/,
    );

    await assert.rejects(
      () =>
        defaultLoadPlaywright({
          env: {},
          importFn: failingImport,
        }),
      /Playwright is not available in this environment: ERR_MODULE_NOT_FOUND$/,
    );

    // 4. runCapture resolves fake playwright through env.NODE_PATH without deps.loadPlaywright override
    const planPath = path.join(scratch, "plan.json");
    fs.writeFileSync(
      planPath,
      JSON.stringify({
        plan_id: "node-path-plan",
        release_version: "0.1.0",
        dataset: "seed_demo_v1",
        viewport: { width: 1280, height: 800 },
        steps: [{ id: "dash", route: "/dashboard", action: "visit", capture: "screenshot", masks: [] }],
      }),
      "utf8",
    );
    const outDir = path.join(scratch, "out-node-path");
    const stdout = makeBufferStream();
    const stderr = makeBufferStream();
    const code = await runCapture(
      ["--plan", planPath, "--base-url", "http://127.0.0.1:3910", "--out", outDir, ...RELEASE_ARGS],
      {
        repoRoot: ROOT,
        env: { NODE_PATH: globalModulesDir },
        stdout: stdout.stream,
        stderr: stderr.stream,
      },
    );
    assert.equal(code, 0, stderr.read());
    assert.equal(fs.existsSync(path.join(outDir, "dash.png")), true);
    assert.equal(fs.existsSync(path.join(outDir, "manifest.json")), true);
  });

  it("12. requires an explicit, well-formed --release-version and --release-sha (exit 2, no browser)", async () => {
    const base = ["--plan", "docs/operations/capture-plans/seed_demo_v1.json", "--base-url", "http://localhost:3910"];
    const cases = [
      [[], /--release-version X\.Y\.Z is required/],
      [["--release-version", FAKE_VERSION], /--release-sha <40hex> is required/],
      [["--release-sha", FAKE_SHA], /--release-version X\.Y\.Z is required/],
      [["--release-version", "v9.9.1", "--release-sha", FAKE_SHA], /Invalid --release-version/],
      [["--release-version", "9.9", "--release-sha", FAKE_SHA], /Invalid --release-version/],
      [["--release-version", "9.9.1-rc.1", "--release-sha", FAKE_SHA], /Invalid --release-version/],
      [["--release-version", FAKE_VERSION, "--release-sha", "aaaaaaa"], /Invalid --release-sha/],
      [["--release-version", FAKE_VERSION, "--release-sha", "A".repeat(40)], /Invalid --release-sha/],
      [[...RELEASE_ARGS, "--release-sha", FAKE_SHA], /Duplicate --release-sha/],
      [[...RELEASE_ARGS, "--release-version", FAKE_VERSION], /Duplicate --release-version/],
    ];
    for (const [extra, pattern] of cases) {
      const stderr = makeBufferStream();
      const code = await runCapture([...base, "--out", ".tmp-test-p903b/never-created", ...extra], {
        repoRoot: ROOT,
        cwd: ROOT,
        stderr: stderr.stream,
        loadPlaywright: async () => assert.fail("browser must not be loaded"),
      });
      assert.equal(code, 2, extra.join(" "));
      assert.match(stderr.read(), pattern);
    }
    assert.equal(fs.existsSync(path.join(ROOT, ".tmp-test-p903b/never-created")), false);
  });
});
