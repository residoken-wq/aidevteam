#!/usr/bin/env node
/**
 * Playwright documentation capture runner (P9-03B).
 *
 * Usage:
 *   node scripts/doc-capture/run-capture.mjs \
 *     --plan <plan.json> \
 *     --base-url <http://localhost:3910|http://127.0.0.1:3910> \
 *     --out <empty-or-new-dir> \
 *     --release-version <X.Y.Z> \
 *     --release-sha <40hex> \
 *     [--session-cookie-from-env NAME]
 *
 * Security invariants:
 * - Rejects any `--base-url` whose origin is not `http://localhost` or `http://127.0.0.1` (exit 2).
 * - Parses and runs `evaluateCapturePlanSafety` before launching Playwright (exit 3 on failure).
 * - Never accepts passwords; reads session token only from the named env var and never logs it.
 * - Fails closed if a sensitive route has `mask_count === 0` (deletes unmasked screenshot, exit 4).
 * - Refuses non-empty `--out` directory and never overwrites existing files.
 * - Emits `out/manifest.json` with `plan_digest`, `release_version`, `release_sha`, `files[]`, and `requiresHuman: true`.
 * - The captured release comes only from `--release-version` / `--release-sha`, never from the plan. The app does not
 *   expose its version, so the manifest records it as `operator_supplied` with `release_verified: false` (P9-07C).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RELEASE_SOURCE_OPERATOR, validateReleaseInput } from "../lib/capture-release.mjs";
import { validateOutDir } from "../lib/gh.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_REPO_ROOT = path.resolve(__dirname, "../..");

export const MAX_PLAN_BYTES = 512 * 1024;
export const SESSION_COOKIE_NAME = "__Host-cc_session";
export const MASK_COLOR = "#0f172a";
const ENV_NAME_RE = /^[A-Z_][A-Z0-9_]*$/;
const VAR_NAME_RE = /^[A-Za-z0-9_]+$/;
const VAR_VALUE_RE = /^[A-Za-z0-9-]+$/;
const ROUTE_VAR_RE = /\{\{([A-Za-z0-9_]+)\}\}/g;

/**
 * Approved sensitive routes (D-2026-12-21-14, DOC_CAPTURE_PLAN.md §4.3).
 * All screenshot steps on these routes MUST declare non-empty `masks` and match >= 1 element.
 */
export const APPROVED_SENSITIVE_ROUTES = [
  "/audit",
  "/approvals",
  "/inbox",
  "/members",
  "/projects/:slug/members",
  "/platform/orgs",
  "/provider-accounts",
  "/profile",
  "/support/tickets",
  "/support/:slug/tickets",
  "/support/:slug/tickets/:ticketId",
];

/**
 * Approved capture routes (D-2026-12-21-14, DOC_CAPTURE_PLAN.md §4.2 + §4.3).
 */
export const APPROVED_ALLOWED_ROUTES = [
  "/",
  "/dashboard",
  "/metrics",
  "/portfolio",
  "/usage",
  "/projects",
  "/projects/:slug/tasks",
  "/projects/:slug/tasks/:number",
  "/projects/:slug/tasks/:number/contract",
  "/projects/:slug/tasks/:number/runs",
  "/projects/:slug/planning",
  "/projects/:slug/github",
  "/tasks",
  "/agents",
  "/agents/chart",
  "/agents/monitor",
  "/workers",
  "/runs",
  "/runs/:id",
  "/releases/calendar",
  "/support",
  "/support/:slug",
  "/support/:slug/kb",
  ...APPROVED_SENSITIVE_ROUTES,
];

export class ArgumentError extends Error {}
export class OverwriteError extends Error {}
export class SafetyError extends Error {}

export async function loadDocCaptureContracts(repoRoot = DEFAULT_REPO_ROOT) {
  let contracts;
  try {
    contracts = await import("@aidevteam/contracts");
  } catch {
    const distPath = path.resolve(repoRoot, "packages/contracts/dist/index.js");
    if (!fs.existsSync(distPath)) {
      throw new Error("@aidevteam/contracts is not built; run 'pnpm build:packages' first");
    }
    contracts = await import(`file://${distPath.replace(/\\/g, "/")}`);
  }
  const { DocCapturePlanSchema, evaluateCapturePlanSafety, capturePlanDigest } = contracts;
  if (
    !DocCapturePlanSchema ||
    typeof evaluateCapturePlanSafety !== "function" ||
    typeof capturePlanDigest !== "function"
  ) {
    throw new Error("@aidevteam/contracts is missing doc-capture-plan exports");
  }
  return { DocCapturePlanSchema, evaluateCapturePlanSafety, capturePlanDigest };
}

export function parseArgs(argv) {
  const args = {
    plan: null,
    baseUrl: null,
    out: null,
    sessionCookieFromEnv: null,
    releaseVersion: null,
    releaseSha: null,
    vars: {},
  };

  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (
      flag === "--plan" ||
      flag === "--base-url" ||
      flag === "--out" ||
      flag === "--session-cookie-from-env" ||
      flag === "--release-version" ||
      flag === "--release-sha" ||
      flag === "--var"
    ) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new ArgumentError(`Missing value for ${flag}`);
      }
      i += 1;
      if (flag === "--plan") {
        if (args.plan !== null) throw new ArgumentError("Duplicate --plan flag");
        args.plan = value;
      } else if (flag === "--base-url") {
        if (args.baseUrl !== null) throw new ArgumentError("Duplicate --base-url flag");
        args.baseUrl = value;
      } else if (flag === "--out") {
        if (args.out !== null) throw new ArgumentError("Duplicate --out flag");
        args.out = value;
      } else if (flag === "--session-cookie-from-env") {
        if (args.sessionCookieFromEnv !== null) {
          throw new ArgumentError("Duplicate --session-cookie-from-env flag");
        }
        if (!ENV_NAME_RE.test(value)) {
          throw new ArgumentError(`Invalid env var name for --session-cookie-from-env: ${value}`);
        }
        args.sessionCookieFromEnv = value;
      } else if (flag === "--release-version") {
        if (args.releaseVersion !== null) throw new ArgumentError("Duplicate --release-version flag");
        args.releaseVersion = value;
      } else if (flag === "--release-sha") {
        if (args.releaseSha !== null) throw new ArgumentError("Duplicate --release-sha flag");
        args.releaseSha = value;
      } else if (flag === "--var") {
        const eqIdx = value.indexOf("=");
        if (eqIdx <= 0) {
          throw new ArgumentError(`Invalid --var format (expected name=value): ${value}`);
        }
        const varName = value.slice(0, eqIdx);
        const varValue = value.slice(eqIdx + 1);
        if (!VAR_NAME_RE.test(varName)) {
          throw new ArgumentError(`Invalid --var name: ${varName}`);
        }
        if (!VAR_VALUE_RE.test(varValue)) {
          throw new ArgumentError(
            `Invalid --var value for '${varName}': only [A-Za-z0-9-] characters are allowed`,
          );
        }
        if (Object.prototype.hasOwnProperty.call(args.vars, varName)) {
          throw new ArgumentError(`Duplicate --var for '${varName}'`);
        }
        args.vars[varName] = varValue;
      }
    } else {
      throw new ArgumentError(`Unknown or unexpected argument: ${flag}`);
    }
  }

  if (!args.plan) throw new ArgumentError("--plan <file> is required");
  if (!args.baseUrl) throw new ArgumentError("--base-url <url> is required");
  if (!args.out) throw new ArgumentError("--out <dir> is required");
  try {
    validateReleaseInput(args.releaseVersion, args.releaseSha);
  } catch (err) {
    throw new ArgumentError(err.message, { cause: err });
  }

  return args;
}

export function validateLocalBaseUrl(rawUrl) {
  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
    throw new ArgumentError("--base-url <url> is required");
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ArgumentError(`Invalid --base-url: ${rawUrl}`);
  }
  if (parsed.protocol !== "http:") {
    throw new ArgumentError(`--base-url must use http:// (got ${parsed.protocol})`);
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new ArgumentError("--base-url must not contain credentials");
  }
  if (parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1") {
    throw new ArgumentError(
      `--base-url must target localhost or 127.0.0.1 (got ${parsed.hostname})`,
    );
  }
  if (parsed.pathname !== "/" || parsed.search !== "" || parsed.hash !== "") {
    throw new ArgumentError("--base-url must be a bare origin without path, query, or hash");
  }
  return parsed.origin;
}

export function validatePlanFile(planPath, cwd = process.cwd()) {
  const resolved = path.resolve(cwd, planPath);
  if (!fs.existsSync(resolved)) {
    throw new SafetyError(`Capture plan file not found: ${planPath}`);
  }
  const stat = fs.statSync(resolved);
  if (!stat.isFile()) {
    throw new SafetyError(`Capture plan path is not a file: ${planPath}`);
  }
  if (stat.size > MAX_PLAN_BYTES) {
    throw new SafetyError(`Capture plan exceeds max size (${MAX_PLAN_BYTES} bytes)`);
  }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(resolved, "utf8"));
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Invalid JSON";
    throw new SafetyError(`Failed to parse capture plan JSON: ${msg}`);
  }
  return raw;
}

export function validateAndEvaluatePlan(rawPlan, contracts, options = {}) {
  const parsed = contracts.DocCapturePlanSchema.safeParse(rawPlan);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .slice(0, 5)
      .map((iss) => `${iss.path.join(".") || "root"}: ${iss.message}`)
      .join("; ");
    throw new SafetyError(`Invalid capture plan schema: ${issues}`);
  }

  const allowedRoutes = options.allowedRoutes ?? APPROVED_ALLOWED_ROUTES;
  const sensitiveRoutes = options.sensitiveRoutes ?? APPROVED_SENSITIVE_ROUTES;
  const safety = contracts.evaluateCapturePlanSafety(parsed.data, {
    allowedRoutes,
    sensitiveRoutes,
  });

  if (!safety.ok) {
    const summary = safety.violations
      .map((v) => `${v.step_id}:${v.code}`)
      .join(", ");
    throw new SafetyError(`Capture plan failed safety evaluation: ${summary}`);
  }

  return {
    plan: parsed.data,
    safety,
    digest: contracts.capturePlanDigest(parsed.data),
  };
}

function splitSegments(routePath) {
  const trimmed = routePath.length > 1 && routePath.endsWith("/") ? routePath.slice(0, -1) : routePath;
  if (trimmed === "/") return [];
  return trimmed.slice(1).split("/");
}

export function isRouteSensitive(route, sensitiveRoutes = APPROVED_SENSITIVE_ROUTES) {
  const routeSegs = splitSegments(route);
  return sensitiveRoutes.some((pattern) => {
    const patSegs = splitSegments(pattern);
    if (patSegs.length === 0) return routeSegs.length === 0;
    if (routeSegs.length < patSegs.length) return false;
    for (let i = 0; i < patSegs.length; i++) {
      const pat = patSegs[i];
      if (pat.startsWith(":")) continue;
      if (pat !== routeSegs[i]) return false;
    }
    return true;
  });
}

export function substituteRouteVars(rawPlan, vars = {}) {
  if (!rawPlan || typeof rawPlan !== "object" || !Array.isArray(rawPlan.steps)) {
    return rawPlan;
  }

  const substitutedSteps = rawPlan.steps.map((step) => {
    if (!step || typeof step !== "object" || typeof step.route !== "string") {
      return step;
    }
    const route = step.route.replace(ROUTE_VAR_RE, (_match, varName) => {
      if (!Object.prototype.hasOwnProperty.call(vars, varName)) {
        throw new SafetyError(
          `Unresolved route variable '{{${varName}}}' in step '${step.id ?? "unknown"}'`,
        );
      }
      const val = vars[varName];
      if (typeof val !== "string" || !VAR_VALUE_RE.test(val)) {
        throw new SafetyError(
          `Invalid value for route variable '{{${varName}}}' in step '${step.id ?? "unknown"}'`,
        );
      }
      return val;
    });
    if (route.includes("{{") || route.includes("}}")) {
      throw new SafetyError(
        `Invalid route variable syntax in step '${step.id ?? "unknown"}': ${route}`,
      );
    }
    return { ...step, route };
  });

  return { ...rawPlan, steps: substitutedSteps };
}

export function verifyNavigation({ route, status, finalPathname }) {
  if (status === null || status === undefined || typeof status !== "number" || status >= 400) {
    return {
      ok: false,
      reason: `Route '${route}' returned HTTP ${status ?? "null"}`,
    };
  }
  if (
    typeof finalPathname === "string" &&
    finalPathname !== route &&
    finalPathname.startsWith("/login")
  ) {
    return {
      ok: false,
      reason: `Route '${route}' redirected to '${finalPathname}': session không hợp lệ`,
    };
  }
  if (typeof finalPathname === "string" && finalPathname.length > 0 && finalPathname !== route) {
    return {
      ok: true,
      warning: `Route '${route}' redirected to '${finalPathname}'`,
    };
  }
  return { ok: true };
}

export function verifyStepMaskCount({ isSensitive, capture, maskCount }) {
  if (capture === "screenshot" && isSensitive && (!Number.isInteger(maskCount) || maskCount <= 0)) {
    return {
      ok: false,
      reason: "Sensitive route captured with 0 masked elements (fail-closed)",
    };
  }
  return { ok: true };
}

export function sha256File(filePath) {
  const data = fs.readFileSync(filePath);
  const hex = crypto.createHash("sha256").update(data).digest("hex");
  return `sha256:${hex}`;
}

export function buildCaptureManifest({
  plan,
  planDigest,
  release,
  files,
  warnings = [],
  generatedAt = new Date().toISOString(),
}) {
  return {
    plan_id: plan.plan_id,
    plan_digest: planDigest,
    release_version: release.version,
    release_sha: release.sha,
    release_source: RELEASE_SOURCE_OPERATOR,
    release_verified: false,
    plan_declared_release_version: plan.release_version,
    dataset: plan.dataset,
    generated_at: generatedAt,
    requiresHuman: true,
    ...(warnings.length > 0 ? { warnings } : {}),
    files: files.map((entry) => ({
      ...entry,
      release_version: release.version,
      release_sha: release.sha,
    })),
  };
}

export async function defaultLoadPlaywright(options = {}) {
  const env = options.env ?? process.env;
  const importFn = options.importFn ?? ((specifier) => import(specifier));
  const createRequireFn = options.createRequireFn ?? createRequire;

  try {
    return await importFn("playwright");
  } catch (err) {
    const rawNodePath = typeof env.NODE_PATH === "string" ? env.NODE_PATH : "";
    const searchPaths = rawNodePath
      .split(path.delimiter)
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);

    let fallbackErr = null;
    if (searchPaths.length > 0) {
      const req = createRequireFn(import.meta.url);
      for (const dir of searchPaths) {
        for (const candidate of [
          () => req.resolve(path.resolve(dir, "playwright")),
          () => req.resolve("playwright", { paths: [dir] }),
        ]) {
          try {
            const resolved = candidate();
            return req(resolved);
          } catch (e) {
            fallbackErr = e;
          }
        }
      }
    }

    const msg = err instanceof Error ? err.message : String(err);
    const fallbackNote =
      fallbackErr !== null
        ? ` (NODE_PATH fallback failed: ${fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr)})`
        : "";
    throw new Error(`Playwright is not available in this environment: ${msg}${fallbackNote}`, {
      cause: err,
    });
  }
}

async function executeStep(page, baseOrigin, step, outDir, sensitiveRoutes) {
  const targetUrl = `${baseOrigin}${step.route}`;
  const currentPathname = (() => {
    try {
      return new URL(page.url()).pathname;
    } catch {
      return "";
    }
  })();

  let navigationWarning = null;
  if (step.action === "visit" || currentPathname !== step.route) {
    const response = await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
    const finalPathname = (() => {
      try {
        return new URL(page.url()).pathname;
      } catch {
        return "";
      }
    })();
    const navCheck = verifyNavigation({
      route: step.route,
      status: response ? response.status() : null,
      finalPathname,
    });
    if (!navCheck.ok) {
      throw new Error(`Step '${step.id}' (${step.route}): ${navCheck.reason}`);
    }
    if (navCheck.warning) {
      navigationWarning = navCheck.warning;
    }
  }

  if (step.action === "wait_for" && step.selector) {
    await page.locator(step.selector).first().waitFor({ state: "visible", timeout: 15_000 });
  } else if (step.action === "click" && step.selector) {
    await page.locator(step.selector).first().click({ timeout: 15_000 });
    await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
  } else if (step.action === "fill_fake" && step.selector && step.value_fake !== undefined) {
    await page.locator(step.selector).first().fill(step.value_fake, { timeout: 15_000 });
  }

  if (step.capture !== "screenshot") {
    return { entry: null, warning: navigationWarning };
  }

  const maskLocators = [];
  let maskCount = 0;
  for (const maskSelector of step.masks) {
    const locator = page.locator(maskSelector);
    const count = await locator.count();
    maskCount += count;
    if (count > 0) {
      maskLocators.push(locator);
    }
  }

  const fileName = `${step.id}.png`;
  const filePath = path.join(outDir, fileName);
  try {
    await page.screenshot({
      path: filePath,
      fullPage: true,
      mask: maskLocators,
      maskColor: MASK_COLOR,
    });

    const sensitive = isRouteSensitive(step.route, sensitiveRoutes);
    const maskCheck = verifyStepMaskCount({
      isSensitive: sensitive,
      capture: step.capture,
      maskCount,
    });

    if (!maskCheck.ok) {
      fs.rmSync(filePath, { force: true });
      throw new Error(`Step '${step.id}' (${step.route}): ${maskCheck.reason}`);
    }

    return {
      entry: {
        step_id: step.id,
        route: step.route,
        file: fileName,
        sha256: sha256File(filePath),
        mask_count: maskCount,
        sensitive,
        ...(navigationWarning ? { warning: navigationWarning } : {}),
      },
      warning: navigationWarning,
    };
  } catch (err) {
    fs.rmSync(filePath, { force: true });
    throw err;
  }
}

export async function runCapture(argv, deps = {}) {
  const stdout = deps.stdout ?? process.stdout;
  const stderr = deps.stderr ?? process.stderr;
  const repoRoot = deps.repoRoot ?? DEFAULT_REPO_ROOT;
  const cwd = deps.cwd ?? process.cwd();
  const env = deps.env ?? process.env;
  const loadContracts = deps.loadContracts ?? (() => loadDocCaptureContracts(repoRoot));
  const loadPlaywright = deps.loadPlaywright ?? (() => defaultLoadPlaywright({ env }));

  let args;
  let baseOrigin;
  try {
    args = parseArgs(argv);
    baseOrigin = validateLocalBaseUrl(args.baseUrl);
  } catch (err) {
    stderr.write(`Argument error: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }

  let sessionToken = null;
  if (args.sessionCookieFromEnv) {
    const rawToken = env[args.sessionCookieFromEnv];
    if (typeof rawToken !== "string" || rawToken.trim().length === 0) {
      stderr.write(`Missing or empty session cookie env var: ${args.sessionCookieFromEnv}\n`);
      return 2;
    }
    sessionToken = rawToken.trim();
  }

  let outDir;
  try {
    outDir = validateOutDir(args.out, repoRoot, cwd);
  } catch (err) {
    stderr.write(`Output directory error: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }

  let planData;
  try {
    const contracts = await loadContracts();
    const rawPlan = validatePlanFile(args.plan, cwd);
    const substitutedPlan = substituteRouteVars(rawPlan, args.vars);
    planData = validateAndEvaluatePlan(substitutedPlan, contracts);
  } catch (err) {
    stderr.write(`Plan validation error: ${err instanceof Error ? err.message : String(err)}\n`);
    return 3;
  }

  if (planData.plan.release_version !== args.releaseVersion) {
    stderr.write(
      `Note: plan declares release_version ${planData.plan.release_version}; recording captured release ${args.releaseVersion} from --release-version.\n`,
    );
  }

  let playwright;
  try {
    playwright = await loadPlaywright();
  } catch (err) {
    stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }

  fs.mkdirSync(outDir, { recursive: true });

  const browser = await playwright.chromium.launch();
  const capturedFiles = [];
  const warnings = [];
  const stepErrors = [];

  try {
    const context = await browser.newContext({
      viewport: planData.plan.viewport,
    });
    if (sessionToken) {
      await context.addCookies([
        {
          name: SESSION_COOKIE_NAME,
          value: sessionToken,
          domain: new URL(baseOrigin).hostname,
          path: "/",
          secure: true,
          httpOnly: true,
          sameSite: "Lax",
        },
      ]);
    }
    const page = await context.newPage();

    for (const step of planData.plan.steps) {
      try {
        const result = await executeStep(
          page,
          baseOrigin,
          step,
          outDir,
          APPROVED_SENSITIVE_ROUTES,
        );
        if (result?.warning) {
          warnings.push({ step_id: step.id, route: step.route, warning: result.warning });
        }
        if (result?.entry) {
          capturedFiles.push(result.entry);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        stepErrors.push(msg);
        stderr.write(`FAIL ${step.id}: ${msg}\n`);
      }
    }
  } finally {
    await browser.close();
  }

  if (stepErrors.length > 0) {
    stderr.write(`Capture failed with ${stepErrors.length} error(s).\n`);
    return 4;
  }

  const manifest = buildCaptureManifest({
    plan: planData.plan,
    planDigest: planData.digest,
    release: { version: args.releaseVersion, sha: args.releaseSha },
    files: capturedFiles,
    warnings,
  });
  const manifestPath = path.join(outDir, "manifest.json");
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, {
    encoding: "utf8",
    flag: "wx",
  });

  stdout.write(
    `Captured ${capturedFiles.length} screenshots -> ${path.relative(repoRoot, manifestPath)}\n`,
  );
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  runCapture(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      process.stderr.write(`Unexpected error: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    });
}
