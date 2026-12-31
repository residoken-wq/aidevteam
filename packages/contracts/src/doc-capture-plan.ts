import { z } from "zod";
import { rejectNullBytes, SlugSchema } from "./common";
import { canonicalJson, sha256Hex } from "./github-issue";

/**
 * Pure documentation capture plan contract & safety evaluator (P9-03A).
 * - Pure functions only: no Playwright, no browser, no DB, no network, no `node:*` imports.
 * - Enforces fixed demo dataset (`seed_demo_v1`), strict route allowlisting with hard-blocked
 *   sensitive prefixes (`auth`, `login`, `callback`, `settings/secrets`, `api`), mandatory masking
 *   on sensitive routes, explicit fake fill values, and forbidden selector detection.
 * - `requiresHuman` is always `true` (publication and route approval remain human-gated).
 */

export const DOC_CAPTURE_DATASET = "seed_demo_v1" as const;
export const DOC_CAPTURE_PLAN_MAX_STEPS = 100;
export const DOC_CAPTURE_SELECTOR_MAX_CHARS = 200;
export const DOC_CAPTURE_PLAN_LEVEL_STEP_ID = "__plan__" as const;
export const CAPTURE_MASK_ATTRIBUTE = "data-capture-mask" as const;
export const CAPTURE_MASK_SELECTOR = `[${CAPTURE_MASK_ATTRIBUTE}]` as const;

export const DOC_CAPTURE_ACTIONS = ["visit", "click", "fill_fake", "wait_for"] as const;
export type DocCaptureAction = (typeof DOC_CAPTURE_ACTIONS)[number];
export const DocCaptureActionSchema = z.enum(DOC_CAPTURE_ACTIONS);

export const DOC_CAPTURE_MODES = ["screenshot", "none"] as const;
export type DocCaptureMode = (typeof DOC_CAPTURE_MODES)[number];
export const DocCaptureModeSchema = z.enum(DOC_CAPTURE_MODES);

export const FORBIDDEN_CAPTURE_ROUTE_KEYWORDS = [
  "auth",
  "login",
  "callback",
  "settings/secrets",
  "api",
] as const;

export const DEFAULT_SENSITIVE_CAPTURE_ROUTES = [
  "/audit",
  "/approvals",
  "/support/tickets",
  "/support/:slug/tickets",
  "/support/:slug/tickets/:ticketId",
] as const;

export const CAPTURE_SAFETY_VIOLATION_CODES = [
  "dataset_not_demo",
  "fill_value_not_fake",
  "mask_required",
  "route_not_allowed",
  "selector_forbidden",
] as const;
export type CaptureSafetyViolationCode = (typeof CAPTURE_SAFETY_VIOLATION_CODES)[number];

const SEMVER_RE =
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const RELATIVE_ROUTE_RE = /^\/[A-Za-z0-9/_-]*$/;
const FAKE_EMAIL_RE = /^[^\s@]+@example\.com$/i;
const FAKE_TEST_PREFIX_RE = /^Test [^\r\n]*\S$/;
const FAKE_HOC_VIEN_TEST_RE = /^Học viên Test(?: [^\r\n]*\S)?$/;
const FORBIDDEN_SELECTOR_RE =
  /(?:javascript:|type\s*=\s*["']?password["']?|token|secret|password)/i;

/** Returns true iff `value` is a safe relative route path (`/[A-Za-z0-9/_-]*`, no `//`, no `\u0000`). */
export function isSafeCaptureRoute(value: string): boolean {
  if (value.length === 0 || value.length > 256 || value.includes("\u0000")) {
    return false;
  }
  if (!RELATIVE_ROUTE_RE.test(value) || value.includes("//")) {
    return false;
  }
  return true;
}

/** Returns true iff `route` contains any hard-blocked route keyword (`auth`, `login`, `callback`, `settings/secrets`, `api`). */
export function isForbiddenCaptureRoute(route: string): boolean {
  const lower = route.toLowerCase();
  return FORBIDDEN_CAPTURE_ROUTE_KEYWORDS.some((kw) => lower.includes(kw));
}

/** Returns true iff `value` matches an explicit fake pattern (`*@example.com`, `Test ...`, or `Học viên Test...`). */
export function isFakeFillValue(value: string): boolean {
  if (
    value.length === 0 ||
    value.length > DOC_CAPTURE_SELECTOR_MAX_CHARS ||
    value.includes("\u0000")
  ) {
    return false;
  }
  return (
    FAKE_EMAIL_RE.test(value) ||
    FAKE_TEST_PREFIX_RE.test(value) ||
    FAKE_HOC_VIEN_TEST_RE.test(value)
  );
}

/** Returns true iff a step `selector` targets password/token/secret fields, `javascript:`, or `\u0000`. */
export function isForbiddenSelector(selector: string): boolean {
  if (selector.includes("\u0000")) {
    return true;
  }
  return FORBIDDEN_SELECTOR_RE.test(selector);
}

export const DocCaptureViewportSchema = z
  .object({
    width: z.number().int().min(320).max(3840),
    height: z.number().int().min(320).max(2160),
  })
  .strict();

export type DocCaptureViewport = z.infer<typeof DocCaptureViewportSchema>;

export const DocCaptureRouteSchema = rejectNullBytes(
  z
    .string()
    .min(1, "route is required")
    .max(256, "route: at most 256 characters")
    .regex(RELATIVE_ROUTE_RE, "route must start with '/' and only contain [A-Za-z0-9/_-]")
    .refine((v) => !v.includes("//"), "route must not contain '//'"),
);

export const DocCaptureSelectorSchema = rejectNullBytes(
  z
    .string()
    .min(1, "selector cannot be empty")
    .max(
      DOC_CAPTURE_SELECTOR_MAX_CHARS,
      `selector: at most ${DOC_CAPTURE_SELECTOR_MAX_CHARS} characters`,
    )
    .refine((v) => v.trim().length > 0, "selector cannot be blank")
    .refine((v) => !/javascript:/i.test(v), "selector must not contain javascript:"),
);

export const DocCaptureFakeValueSchema = rejectNullBytes(
  z
    .string()
    .min(1, "value_fake cannot be empty")
    .max(
      DOC_CAPTURE_SELECTOR_MAX_CHARS,
      `value_fake: at most ${DOC_CAPTURE_SELECTOR_MAX_CHARS} characters`,
    )
    .refine(
      isFakeFillValue,
      "value_fake must match an explicit fake pattern (*@example.com, 'Test ...', or 'Học viên Test...')",
    ),
);

export const DocCaptureStepSchema = z
  .object({
    id: SlugSchema,
    route: DocCaptureRouteSchema,
    action: DocCaptureActionSchema,
    selector: DocCaptureSelectorSchema.optional(),
    value_fake: DocCaptureFakeValueSchema.optional(),
    capture: DocCaptureModeSchema,
    masks: z.array(DocCaptureSelectorSchema).max(50),
  })
  .strict()
  .superRefine((step, ctx) => {
    if (step.action === "fill_fake" && step.value_fake === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["value_fake"],
        message: "value_fake is required when action is 'fill_fake'",
      });
    }
    if (step.action !== "fill_fake" && step.value_fake !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["value_fake"],
        message: "value_fake is only allowed when action is 'fill_fake'",
      });
    }
  });

export type DocCaptureStep = z.infer<typeof DocCaptureStepSchema>;

export const DocCaptureReleaseVersionSchema = rejectNullBytes(
  z
    .string()
    .max(128, "release_version: at most 128 characters")
    .regex(SEMVER_RE, "release_version must be valid semver"),
);

export const DocCapturePlanSchema = z
  .object({
    plan_id: SlugSchema,
    /** Version the plan was written for. NOT the captured release: that comes from the runner's --release-version (P9-07C). */
    release_version: DocCaptureReleaseVersionSchema,
    dataset: z.literal(DOC_CAPTURE_DATASET),
    viewport: DocCaptureViewportSchema,
    steps: z.array(DocCaptureStepSchema).min(1).max(DOC_CAPTURE_PLAN_MAX_STEPS),
  })
  .strict()
  .superRefine((plan, ctx) => {
    const seen = new Set<string>();
    for (let i = 0; i < plan.steps.length; i++) {
      const step = plan.steps[i];
      if (!step) continue;
      if (seen.has(step.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["steps", i, "id"],
          message: `duplicate step id: ${step.id}`,
        });
      }
      seen.add(step.id);
    }
  });

export type DocCapturePlan = z.infer<typeof DocCapturePlanSchema>;

export interface DocCaptureStepSafetyInput {
  readonly id: string;
  readonly route: string;
  readonly action: DocCaptureAction;
  readonly selector?: string;
  readonly value_fake?: string;
  readonly capture: DocCaptureMode;
  readonly masks: readonly string[];
}

export interface DocCapturePlanSafetyInput {
  readonly plan_id: string;
  readonly release_version: string;
  readonly dataset: string;
  readonly viewport: DocCaptureViewport;
  readonly steps: readonly DocCaptureStepSafetyInput[];
}

export interface CapturePlanSafetyOptions {
  readonly allowedRoutes: readonly string[];
  readonly sensitiveRoutes?: readonly string[];
}

export interface CaptureSafetyViolation {
  readonly step_id: string;
  readonly code: CaptureSafetyViolationCode;
}

export interface CapturePlanSafetyResult {
  readonly ok: boolean;
  readonly violations: CaptureSafetyViolation[];
  readonly requiresHuman: true;
}

function compareCodePoints(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length) {
    const ca = a.codePointAt(i) ?? 0;
    const cb = b.codePointAt(i) ?? 0;
    if (ca !== cb) return ca - cb;
    i += ca > 0xffff ? 2 : 1;
  }
  return a.length - b.length;
}

function normalizeRoutePath(route: string): string {
  if (route.length > 1 && route.endsWith("/")) {
    return route.slice(0, -1);
  }
  return route;
}

function splitRouteSegments(route: string): string[] {
  const normalized = normalizeRoutePath(route);
  if (normalized === "/") return [];
  return normalized.slice(1).split("/");
}

function isValidPatternSegment(segment: string): boolean {
  if (segment.startsWith(":")) {
    return segment.length > 1 && /^[A-Za-z0-9_-]+$/.test(segment.slice(1));
  }
  return /^[A-Za-z0-9_-]+$/.test(segment);
}

function isValidPatternRoute(pattern: string): boolean {
  if (pattern.length === 0 || pattern.length > 256 || pattern.includes("\u0000")) {
    return false;
  }
  if (!pattern.startsWith("/") || pattern.includes("//")) {
    return false;
  }
  if (pattern === "/") return true;
  const segs = splitRouteSegments(pattern);
  return segs.length > 0 && segs.every(isValidPatternSegment);
}

function matchRoutePattern(route: string, pattern: string, allowPrefix: boolean): boolean {
  if (!isSafeCaptureRoute(route) || !isValidPatternRoute(pattern)) {
    return false;
  }
  const routeSegs = splitRouteSegments(route);
  const patternSegs = splitRouteSegments(pattern);

  if (patternSegs.length === 0) {
    return routeSegs.length === 0;
  }
  if (allowPrefix) {
    if (routeSegs.length < patternSegs.length) return false;
  } else if (routeSegs.length !== patternSegs.length) {
    return false;
  }

  for (let i = 0; i < patternSegs.length; i++) {
    const pat = patternSegs[i];
    const seg = routeSegs[i];
    if (pat === undefined || seg === undefined || seg.length === 0) {
      return false;
    }
    if (pat.startsWith(":")) {
      continue;
    }
    if (pat !== seg) {
      return false;
    }
  }
  return true;
}

function isRouteInAllowlist(route: string, allowedRoutes: readonly string[]): boolean {
  if (!isSafeCaptureRoute(route) || isForbiddenCaptureRoute(route)) {
    return false;
  }
  return allowedRoutes.some(
    (allowed) => !isForbiddenCaptureRoute(allowed) && matchRoutePattern(route, allowed, false),
  );
}

function isSensitiveRoute(route: string, sensitiveRoutes: readonly string[]): boolean {
  return sensitiveRoutes.some((sensitive) => matchRoutePattern(route, sensitive, true));
}

/**
 * Pure fail-closed safety evaluator for documentation capture plans.
 * Deterministic: violations are emitted in plan step order (`__plan__` first, then `steps[0..N-1]`),
 * sorted by violation code within each step. `requiresHuman` is always `true`.
 */
export function evaluateCapturePlanSafety(
  plan: DocCapturePlanSafetyInput,
  options: CapturePlanSafetyOptions,
): CapturePlanSafetyResult {
  const sensitiveRoutes = options.sensitiveRoutes ?? DEFAULT_SENSITIVE_CAPTURE_ROUTES;
  const violations: CaptureSafetyViolation[] = [];

  if (plan.dataset !== DOC_CAPTURE_DATASET) {
    violations.push({
      step_id: DOC_CAPTURE_PLAN_LEVEL_STEP_ID,
      code: "dataset_not_demo",
    });
  }

  for (const step of plan.steps) {
    const stepCodes = new Set<CaptureSafetyViolationCode>();

    if (!isRouteInAllowlist(step.route, options.allowedRoutes)) {
      stepCodes.add("route_not_allowed");
    }

    if (
      step.capture === "screenshot" &&
      isSensitiveRoute(step.route, sensitiveRoutes) &&
      step.masks.length === 0
    ) {
      stepCodes.add("mask_required");
    }

    if (
      (step.action === "fill_fake" &&
        (typeof step.value_fake !== "string" || !isFakeFillValue(step.value_fake))) ||
      (step.action !== "fill_fake" && step.value_fake !== undefined)
    ) {
      stepCodes.add("fill_value_not_fake");
    }

    if (step.selector !== undefined && isForbiddenSelector(step.selector)) {
      stepCodes.add("selector_forbidden");
    }

    const sortedCodes = [...stepCodes].sort(compareCodePoints);
    for (const code of sortedCodes) {
      violations.push({ step_id: step.id, code });
    }
  }

  return {
    ok: violations.length === 0,
    violations,
    requiresHuman: true,
  };
}

/**
 * Deterministic `"sha256:<hex>"` digest of the canonical JSON representation of a capture plan.
 * Reuses pure `canonicalJson` and `sha256Hex` from `./github-issue` without any `node:*` imports.
 */
export function capturePlanDigest(plan: DocCapturePlan): string {
  return `sha256:${sha256Hex(canonicalJson(plan))}`;
}
