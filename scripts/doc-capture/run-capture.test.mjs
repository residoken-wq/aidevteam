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
  isRouteSensitive,
  loadDocCaptureContracts,
  parseArgs,
  runCapture,
  validateAndEvaluatePlan,
  validateLocalBaseUrl,
  verifyStepMaskCount,
} from "./run-capture.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");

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
    ]);
    assert.equal(parsed.plan, "docs/operations/capture-plans/seed_demo_v1.json");
    assert.equal(parsed.baseUrl, "http://localhost:3910");
    assert.equal(parsed.out, ".tmp-out");
    assert.equal(parsed.sessionCookieFromEnv, "ADMIN_TOKEN");

    assert.throws(() => parseArgs(["--plan", "a.json", "--base-url", "http://localhost:3910"]), ArgumentError);
    assert.throws(
      () => parseArgs(["--plan", "a.json", "--base-url", "http://localhost:3910", "--out", "o", "--password", "x"]),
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

    const result = validateAndEvaluatePlan(rawPlan, contracts, {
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
      ["--plan", badPlanPath, "--base-url", "https://evil.example.com", "--out", path.join(scratch, "new-out")],
      { repoRoot: ROOT, stderr: stderr1.stream, loadPlaywright: mockPlaywright },
    );
    assert.equal(codeUrl, 2);
    assert.equal(browserLaunched, false);

    const stderr2 = makeBufferStream();
    const codeOut = await runCapture(
      ["--plan", badPlanPath, "--base-url", "http://127.0.0.1:3910", "--out", outDir],
      { repoRoot: ROOT, stderr: stderr2.stream, loadPlaywright: mockPlaywright },
    );
    assert.equal(codeOut, 1);
    assert.equal(browserLaunched, false);

    const stderr3 = makeBufferStream();
    const codeSafety = await runCapture(
      ["--plan", badPlanPath, "--base-url", "http://127.0.0.1:3910", "--out", path.join(scratch, "empty-out")],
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
      ["--plan", planPath, "--base-url", "http://localhost:3910", "--out", failOut],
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
    assert.equal(manifest.release_version, "0.1.0");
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
});
