import { describe, expect, it } from "vitest";
import {
  CAPTURE_MASK_ATTRIBUTE,
  CAPTURE_MASK_SELECTOR,
  CAPTURE_SAFETY_VIOLATION_CODES,
  capturePlanDigest,
  DEFAULT_SENSITIVE_CAPTURE_ROUTES,
  DOC_CAPTURE_DATASET,
  DocCapturePlanSchema,
  evaluateCapturePlanSafety,
  type CapturePlanSafetyOptions,
  type DocCapturePlan,
} from "./doc-capture-plan";

const DEFAULT_OPTIONS: CapturePlanSafetyOptions = {
  allowedRoutes: [
    "/",
    "/dashboard",
    "/projects",
    "/projects/:slug/tasks",
    "/audit",
    "/approvals",
    "/support/:slug/tickets",
  ],
  sensitiveRoutes: [...DEFAULT_SENSITIVE_CAPTURE_ROUTES],
};

function makeValidPlan(overrides: Partial<DocCapturePlan> = {}): DocCapturePlan {
  return {
    plan_id: "release-0-2-guide",
    release_version: "0.2.0",
    dataset: DOC_CAPTURE_DATASET,
    viewport: { width: 1280, height: 720 },
    steps: [
      {
        id: "open-dashboard",
        route: "/dashboard",
        action: "visit",
        capture: "screenshot",
        masks: [],
      },
      {
        id: "fill-fake-search",
        route: "/projects/example-project/tasks",
        action: "fill_fake",
        selector: 'input[name="search"]',
        value_fake: "Test Task 01",
        capture: "none",
        masks: [],
      },
    ],
    ...overrides,
  };
}

describe("P9-03A DocCapturePlanSchema & evaluateCapturePlanSafety", () => {
  it("1. accepts a valid capture plan and returns ok: true with requiresHuman: true", () => {
    const plan = DocCapturePlanSchema.parse(makeValidPlan());
    const result = evaluateCapturePlanSafety(plan, DEFAULT_OPTIONS);
    expect(result).toEqual({
      ok: true,
      violations: [],
      requiresHuman: true,
    });
  });

  it("2. rejects routes outside options.allowedRoutes with route_not_allowed", () => {
    const plan = DocCapturePlanSchema.parse(
      makeValidPlan({
        steps: [
          {
            id: "unlisted-route",
            route: "/workers",
            action: "visit",
            capture: "screenshot",
            masks: [],
          },
        ],
      }),
    );
    const result = evaluateCapturePlanSafety(plan, DEFAULT_OPTIONS);
    expect(result.ok).toBe(false);
    expect(result.requiresHuman).toBe(true);
    expect(result.violations).toEqual([{ step_id: "unlisted-route", code: "route_not_allowed" }]);
  });

  it("3. forbids auth/login/callback/settings-secrets/api routes even when present in allowlist", () => {
    const forbiddenRoutes = [
      "/auth/github",
      "/login",
      "/oauth/callback",
      "/settings/secrets",
      "/api/v1/projects",
    ];
    const options: CapturePlanSafetyOptions = {
      allowedRoutes: [...DEFAULT_OPTIONS.allowedRoutes, ...forbiddenRoutes],
      sensitiveRoutes: [],
    };
    const plan = DocCapturePlanSchema.parse(
      makeValidPlan({
        steps: forbiddenRoutes.map((route, idx) => ({
          id: `forbidden-${idx}`,
          route,
          action: "visit" as const,
          capture: "none" as const,
          masks: [],
        })),
      }),
    );
    const result = evaluateCapturePlanSafety(plan, options);
    expect(result.ok).toBe(false);
    expect(result.requiresHuman).toBe(true);
    expect(result.violations).toEqual(
      forbiddenRoutes.map((_, idx) => ({
        step_id: `forbidden-${idx}`,
        code: "route_not_allowed",
      })),
    );
  });

  it("4. requires masks when capturing screenshot on sensitive routes (/audit, /approvals, /support/*/tickets)", () => {
    const plan = DocCapturePlanSchema.parse(
      makeValidPlan({
        steps: [
          {
            id: "shot-audit",
            route: "/audit",
            action: "visit",
            capture: "screenshot",
            masks: [],
          },
          {
            id: "shot-approvals",
            route: "/approvals",
            action: "visit",
            capture: "screenshot",
            masks: [],
          },
          {
            id: "shot-tickets",
            route: "/support/demo-app/tickets",
            action: "visit",
            capture: "screenshot",
            masks: [],
          },
        ],
      }),
    );
    const result = evaluateCapturePlanSafety(plan, DEFAULT_OPTIONS);
    expect(result.ok).toBe(false);
    expect(result.requiresHuman).toBe(true);
    expect(result.violations).toEqual([
      { step_id: "shot-audit", code: "mask_required" },
      { step_id: "shot-approvals", code: "mask_required" },
      { step_id: "shot-tickets", code: "mask_required" },
    ]);
  });

  it("5. allows screenshot on sensitive route when masks are non-empty", () => {
    const plan = DocCapturePlanSchema.parse(
      makeValidPlan({
        steps: [
          {
            id: "masked-audit",
            route: "/audit",
            action: "visit",
            capture: "screenshot",
            masks: ['[data-mask="actor"]', ".audit-ip"],
          },
        ],
      }),
    );
    const result = evaluateCapturePlanSafety(plan, DEFAULT_OPTIONS);
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
    expect(result.requiresHuman).toBe(true);
  });

  it("6. does not require masks on sensitive route when capture is 'none'", () => {
    const plan = DocCapturePlanSchema.parse(
      makeValidPlan({
        steps: [
          {
            id: "visit-audit-only",
            route: "/audit",
            action: "wait_for",
            selector: "table[data-testid='audit-table']",
            capture: "none",
            masks: [],
          },
        ],
      }),
    );
    const result = evaluateCapturePlanSafety(plan, DEFAULT_OPTIONS);
    expect(result.ok).toBe(true);
    expect(result.requiresHuman).toBe(true);
  });

  it("7. rejects realistic fill_fake values such as user@realdomain.test in both schema and safety check", () => {
    const raw = makeValidPlan({
      steps: [
        {
          id: "fill-real-email",
          route: "/dashboard",
          action: "fill_fake",
          selector: 'input[name="email"]',
          value_fake: "user@realdomain.test",
          capture: "none",
          masks: [],
        },
      ],
    });
    expect(DocCapturePlanSchema.safeParse(raw).success).toBe(false);

    const safety = evaluateCapturePlanSafety(raw, DEFAULT_OPTIONS);
    expect(safety.ok).toBe(false);
    expect(safety.requiresHuman).toBe(true);
    expect(safety.violations).toEqual([{ step_id: "fill-real-email", code: "fill_value_not_fake" }]);
  });

  it("8. rejects whitespace-smuggled @example.com email like 'user@realdomain.test @example.com'", () => {
    const raw = makeValidPlan({
      steps: [
        {
          id: "fill-smuggled",
          route: "/dashboard",
          action: "fill_fake",
          selector: 'input[name="email"]',
          value_fake: "user@realdomain.test @example.com",
          capture: "none",
          masks: [],
        },
      ],
    });
    expect(DocCapturePlanSchema.safeParse(raw).success).toBe(false);
    const safety = evaluateCapturePlanSafety(raw, DEFAULT_OPTIONS);
    expect(safety.ok).toBe(false);
    expect(safety.violations).toEqual([{ step_id: "fill-smuggled", code: "fill_value_not_fake" }]);
  });

  it("9. accepts explicit fake patterns (*@example.com, 'Test ...', 'Học viên Test ...')", () => {
    const plan = DocCapturePlanSchema.parse(
      makeValidPlan({
        steps: [
          {
            id: "fake-email",
            route: "/dashboard",
            action: "fill_fake",
            selector: 'input[name="email"]',
            value_fake: "test-user-01@example.com",
            capture: "none",
            masks: [],
          },
          {
            id: "fake-test-prefix",
            route: "/dashboard",
            action: "fill_fake",
            selector: 'input[name="project"]',
            value_fake: "Test Project 01",
            capture: "none",
            masks: [],
          },
          {
            id: "fake-hoc-vien",
            route: "/dashboard",
            action: "fill_fake",
            selector: 'input[name="learner"]',
            value_fake: "Học viên Test 01",
            capture: "none",
            masks: [],
          },
        ],
      }),
    );
    const safety = evaluateCapturePlanSafety(plan, DEFAULT_OPTIONS);
    expect(safety.ok).toBe(true);
    expect(safety.requiresHuman).toBe(true);
  });

  it("10. rejects value_fake on non-fill_fake actions and missing value_fake on fill_fake", () => {
    const extraValue = {
      ...makeValidPlan(),
      steps: [
        {
          id: "click-with-value",
          route: "/dashboard",
          action: "click" as const,
          selector: "button#save",
          value_fake: "Test Value",
          capture: "none" as const,
          masks: [],
        },
      ],
    };
    expect(DocCapturePlanSchema.safeParse(extraValue).success).toBe(false);

    const missingValue = {
      ...makeValidPlan(),
      steps: [
        {
          id: "fill-missing-value",
          route: "/dashboard",
          action: "fill_fake" as const,
          selector: 'input[name="title"]',
          capture: "none" as const,
          masks: [],
        },
      ],
    };
    expect(DocCapturePlanSchema.safeParse(missingValue).success).toBe(false);
    const safety = evaluateCapturePlanSafety(missingValue, DEFAULT_OPTIONS);
    expect(safety.violations).toEqual([{ step_id: "fill-missing-value", code: "fill_value_not_fake" }]);
  });

  it("11. flags forbidden selectors targeting password, token, or secret (case-insensitive)", () => {
    const plan = DocCapturePlanSchema.parse(
      makeValidPlan({
        steps: [
          {
            id: "sel-password-attr",
            route: "/dashboard",
            action: "click",
            selector: "input[type=password]",
            capture: "none",
            masks: [],
          },
          {
            id: "sel-token-upper",
            route: "/dashboard",
            action: "wait_for",
            selector: "#API_TOKEN_INPUT",
            capture: "none",
            masks: [],
          },
          {
            id: "sel-secret-mixed",
            route: "/dashboard",
            action: "click",
            selector: '[data-testid="clientSecretField"]',
            capture: "none",
            masks: [],
          },
        ],
      }),
    );
    const safety = evaluateCapturePlanSafety(plan, DEFAULT_OPTIONS);
    expect(safety.ok).toBe(false);
    expect(safety.requiresHuman).toBe(true);
    expect(safety.violations).toEqual([
      { step_id: "sel-password-attr", code: "selector_forbidden" },
      { step_id: "sel-token-upper", code: "selector_forbidden" },
      { step_id: "sel-secret-mixed", code: "selector_forbidden" },
    ]);
  });

  it("12. rejects javascript: URLs and overlong (>200) selectors in schema", () => {
    const jsSelector = makeValidPlan({
      steps: [
        {
          id: "js-sel",
          route: "/dashboard",
          action: "click",
          selector: "javascript:alert(1)",
          capture: "none",
          masks: [],
        },
      ],
    });
    expect(DocCapturePlanSchema.safeParse(jsSelector).success).toBe(false);
    expect(evaluateCapturePlanSafety(jsSelector, DEFAULT_OPTIONS).violations).toEqual([
      { step_id: "js-sel", code: "selector_forbidden" },
    ]);

    const longSelector = makeValidPlan({
      steps: [
        {
          id: "long-sel",
          route: "/dashboard",
          action: "click",
          selector: "a".repeat(201),
          capture: "none",
          masks: [],
        },
      ],
    });
    expect(DocCapturePlanSchema.safeParse(longSelector).success).toBe(false);
  });

  it("13. rejects datasets other than seed_demo_v1 in schema and returns dataset_not_demo in safety check", () => {
    const badDataset = {
      ...makeValidPlan(),
      dataset: "prod_live_v1",
    };
    expect(DocCapturePlanSchema.safeParse(badDataset).success).toBe(false);

    const safety = evaluateCapturePlanSafety(badDataset, DEFAULT_OPTIONS);
    expect(safety.ok).toBe(false);
    expect(safety.requiresHuman).toBe(true);
    expect(safety.violations).toEqual([{ step_id: "__plan__", code: "dataset_not_demo" }]);
  });

  it("14. rejects duplicate step ids in DocCapturePlanSchema", () => {
    const dup = makeValidPlan({
      steps: [
        {
          id: "same-step",
          route: "/dashboard",
          action: "visit",
          capture: "screenshot",
          masks: [],
        },
        {
          id: "same-step",
          route: "/projects",
          action: "visit",
          capture: "screenshot",
          masks: [],
        },
      ],
    });
    expect(DocCapturePlanSchema.safeParse(dup).success).toBe(false);
  });

  it("15. rejects null bytes (U+0000) across plan fields", () => {
    const nullInVersion = { ...makeValidPlan(), release_version: "0.2.0\u0000" };
    expect(DocCapturePlanSchema.safeParse(nullInVersion).success).toBe(false);

    const nullInRoute = makeValidPlan({
      steps: [
        {
          id: "null-route",
          route: "/dashboard\u0000",
          action: "visit",
          capture: "none",
          masks: [],
        },
      ],
    });
    expect(DocCapturePlanSchema.safeParse(nullInRoute).success).toBe(false);

    const nullInSelector = makeValidPlan({
      steps: [
        {
          id: "null-sel",
          route: "/dashboard",
          action: "click",
          selector: "button\u0000",
          capture: "none",
          masks: [],
        },
      ],
    });
    expect(DocCapturePlanSchema.safeParse(nullInSelector).success).toBe(false);

    const nullInFakeValue = makeValidPlan({
      steps: [
        {
          id: "null-val",
          route: "/dashboard",
          action: "fill_fake",
          selector: "input",
          value_fake: "Test \u0000User",
          capture: "none",
          masks: [],
        },
      ],
    });
    expect(DocCapturePlanSchema.safeParse(nullInFakeValue).success).toBe(false);

    const nullInMask = makeValidPlan({
      steps: [
        {
          id: "null-mask",
          route: "/audit",
          action: "visit",
          capture: "screenshot",
          masks: [".row\u0000"],
        },
      ],
    });
    expect(DocCapturePlanSchema.safeParse(nullInMask).success).toBe(false);
  });

  it("16. rejects routes with query strings, fragments, double slashes, or non-leading-slash", () => {
    for (const badRoute of ["/dashboard?x=1", "/dashboard#top", "//evil.example.com", "dashboard", "/a b"]) {
      const candidate = makeValidPlan({
        steps: [
          {
            id: "bad-route",
            route: badRoute,
            action: "visit",
            capture: "none",
            masks: [],
          },
        ],
      });
      expect(DocCapturePlanSchema.safeParse(candidate).success).toBe(false);
    }
  });

  it("17. enforces viewport bounds and step count bounds (1..100)", () => {
    expect(
      DocCapturePlanSchema.safeParse(makeValidPlan({ viewport: { width: 319, height: 720 } })).success,
    ).toBe(false);
    expect(
      DocCapturePlanSchema.safeParse(makeValidPlan({ viewport: { width: 3841, height: 720 } })).success,
    ).toBe(false);
    expect(
      DocCapturePlanSchema.safeParse(makeValidPlan({ viewport: { width: 1280, height: 319 } })).success,
    ).toBe(false);
    expect(
      DocCapturePlanSchema.safeParse(makeValidPlan({ viewport: { width: 1280, height: 2161 } })).success,
    ).toBe(false);
    expect(DocCapturePlanSchema.safeParse(makeValidPlan({ steps: [] })).success).toBe(false);

    const tooManySteps = Array.from({ length: 101 }, (_, i) => ({
      id: `step-${i + 1}`,
      route: "/dashboard",
      action: "visit" as const,
      capture: "none" as const,
      masks: [],
    }));
    expect(DocCapturePlanSchema.safeParse(makeValidPlan({ steps: tooManySteps })).success).toBe(false);
  });

  it("18. rejects unknown fields via .strict() on plan, viewport, and step", () => {
    const extraOnPlan = { ...makeValidPlan(), skipSafetyCheck: true };
    expect(DocCapturePlanSchema.safeParse(extraOnPlan).success).toBe(false);

    const extraOnViewport = {
      ...makeValidPlan(),
      viewport: { width: 1280, height: 720, deviceScaleFactor: 2 },
    };
    expect(DocCapturePlanSchema.safeParse(extraOnViewport).success).toBe(false);

    const extraOnStep = makeValidPlan({
      steps: [
        {
          id: "step-extra",
          route: "/dashboard",
          action: "visit",
          capture: "none",
          masks: [],
          // @ts-expect-error testing strict unknown field rejection
          bypassMask: true,
        },
      ],
    });
    expect(DocCapturePlanSchema.safeParse(extraOnStep).success).toBe(false);
  });

  it("19. sorts violations deterministically by step order then violation code", () => {
    const plan = {
      ...makeValidPlan(),
      dataset: "wrong_dataset",
      steps: [
        {
          id: "zzz-first-step",
          route: "/audit",
          action: "fill_fake" as const,
          selector: "input[type=password]",
          value_fake: "user@realdomain.test",
          capture: "screenshot" as const,
          masks: [],
        },
        {
          id: "aaa-second-step",
          route: "/unlisted",
          action: "click" as const,
          selector: "#secret",
          capture: "none" as const,
          masks: [],
        },
      ],
    };

    const opts: CapturePlanSafetyOptions = {
      allowedRoutes: ["/dashboard"],
      sensitiveRoutes: ["/audit"],
    };

    const first = evaluateCapturePlanSafety(plan, opts);
    const second = evaluateCapturePlanSafety(plan, opts);

    expect(first).toEqual(second);
    expect(first.requiresHuman).toBe(true);
    expect(first.violations).toEqual([
      { step_id: "__plan__", code: "dataset_not_demo" },
      { step_id: "zzz-first-step", code: "fill_value_not_fake" },
      { step_id: "zzz-first-step", code: "mask_required" },
      { step_id: "zzz-first-step", code: "route_not_allowed" },
      { step_id: "zzz-first-step", code: "selector_forbidden" },
      { step_id: "aaa-second-step", code: "route_not_allowed" },
      { step_id: "aaa-second-step", code: "selector_forbidden" },
    ]);
    for (const v of first.violations) {
      expect(CAPTURE_SAFETY_VIOLATION_CODES).toContain(v.code);
    }
  });

  it("20. always sets requiresHuman: true regardless of ok status", () => {
    const valid = DocCapturePlanSchema.parse(makeValidPlan());
    expect(evaluateCapturePlanSafety(valid, DEFAULT_OPTIONS).requiresHuman).toBe(true);

    const invalid = DocCapturePlanSchema.parse(
      makeValidPlan({
        steps: [
          {
            id: "blocked",
            route: "/login",
            action: "visit",
            capture: "none",
            masks: [],
          },
        ],
      }),
    );
    expect(evaluateCapturePlanSafety(invalid, DEFAULT_OPTIONS).requiresHuman).toBe(true);
  });

  it("21. computes deterministic sha256: digest independent of object key order", () => {
    const planA = DocCapturePlanSchema.parse(makeValidPlan());
    const planB: DocCapturePlan = {
      steps: planA.steps.map((step) => ({
        masks: [...step.masks],
        capture: step.capture,
        ...(step.value_fake !== undefined ? { value_fake: step.value_fake } : {}),
        ...(step.selector !== undefined ? { selector: step.selector } : {}),
        action: step.action,
        route: step.route,
        id: step.id,
      })),
      viewport: { height: planA.viewport.height, width: planA.viewport.width },
      dataset: planA.dataset,
      release_version: planA.release_version,
      plan_id: planA.plan_id,
    };

    const digestA = capturePlanDigest(planA);
    const digestB = capturePlanDigest(planB);
    expect(digestA).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(digestA).toBe(digestB);

    const modified = DocCapturePlanSchema.parse(makeValidPlan({ release_version: "0.2.1" }));
    expect(capturePlanDigest(modified)).not.toBe(digestA);
  });

  it("22. enforces segment-exact matching for :param patterns and rejects prefix bleed in allowedRoutes", () => {
    const plan = DocCapturePlanSchema.parse(
      makeValidPlan({
        steps: [
          {
            id: "match-param",
            route: "/projects/example-project/tasks",
            action: "visit",
            capture: "none",
            masks: [],
          },
          {
            id: "extra-segment",
            route: "/projects/example-project/tasks/99",
            action: "visit",
            capture: "none",
            masks: [],
          },
        ],
      }),
    );
    const safety = evaluateCapturePlanSafety(plan, {
      allowedRoutes: ["/projects/:slug/tasks"],
      sensitiveRoutes: [],
    });
    expect(safety.ok).toBe(false);
    expect(safety.violations).toEqual([{ step_id: "extra-segment", code: "route_not_allowed" }]);
  });

  it("23. exports CAPTURE_MASK_ATTRIBUTE and CAPTURE_MASK_SELECTOR and accepts CAPTURE_MASK_SELECTOR on sensitive routes", () => {
    expect(CAPTURE_MASK_ATTRIBUTE).toBe("data-capture-mask");
    expect(CAPTURE_MASK_SELECTOR).toBe("[data-capture-mask]");

    const plan = DocCapturePlanSchema.parse(
      makeValidPlan({
        steps: [
          {
            id: "audit-masked",
            route: "/audit",
            action: "visit",
            capture: "screenshot",
            masks: [CAPTURE_MASK_SELECTOR],
          },
          {
            id: "approvals-masked",
            route: "/approvals",
            action: "visit",
            capture: "screenshot",
            masks: [CAPTURE_MASK_SELECTOR],
          },
        ],
      }),
    );

    const safety = evaluateCapturePlanSafety(plan, DEFAULT_OPTIONS);
    expect(safety).toEqual({
      ok: true,
      violations: [],
      requiresHuman: true,
    });
  });

  it("24. still rejects sensitive route screenshot with mask_required when masks is empty", () => {
    const plan = DocCapturePlanSchema.parse(
      makeValidPlan({
        steps: [
          {
            id: "audit-unmasked",
            route: "/audit",
            action: "visit",
            capture: "screenshot",
            masks: [],
          },
        ],
      }),
    );

    const safety = evaluateCapturePlanSafety(plan, DEFAULT_OPTIONS);
    expect(safety.ok).toBe(false);
    expect(safety.requiresHuman).toBe(true);
    expect(safety.violations).toEqual([{ step_id: "audit-unmasked", code: "mask_required" }]);
  });
});
