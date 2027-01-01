import { z } from "zod";
import { rejectNullBytes } from "./common";
import {
  SUPPORT_TICKET_DESCRIPTION_MAX_CHARS,
  SUPPORT_TICKET_TITLE_MAX_CHARS,
  SupportTicketKindSchema,
} from "./support-ticket-primitives";
import {
  escapeRegExp,
  normalizeTriageText,
  SupportTriageCategorySchema,
} from "./support-triage";

/**
 * Pure deterministic support severity suggestion, SLA targets, and human override contracts (P8-09A).
 * - Advisory only (PACE policy §6): never auto-sets ticket severity, never opens a hotfix, never deploys.
 * - `requiresHuman` is always `true`.
 * - Pure functions, no AI/network/node:* imports (safe for both browser and server bundles).
 */

export const SUPPORT_SEVERITIES = ["SEV1", "SEV2", "SEV3", "SEV4"] as const;
export type SupportSeverity = (typeof SUPPORT_SEVERITIES)[number];
export const SupportSeveritySchema = z.enum(SUPPORT_SEVERITIES);

export const HOTFIX_ELIGIBLE_SEVERITIES = ["SEV1", "SEV2"] as const;

/** Owner approved the default SLA targets on 09/12/2026 (D-2026-12-09-02). */
export const SUPPORT_SLA_APPROVAL_STATUS = "OWNER_APPROVED" as const;

export const SUPPORT_SEVERITY_OVERRIDE_REASON_MIN_CHARS = 10;
export const SUPPORT_SEVERITY_OVERRIDE_REASON_MAX_CHARS = 500;

export const SUPPORT_SEVERITY_REASON_CODES = [
  "baseline_bug",
  "baseline_question_or_feature",
  "triage_category_bug",
  "triage_category_security",
  "security_reported_floor",
  "security_production_unmitigated",
  "data_loss_reported_floor",
  "data_loss_production_no_workaround",
  "payment_production_no_workaround",
  "payment_production_with_workaround",
  "payment_non_production",
  "prod_mass_outage_no_workaround",
  "mass_users_affected",
  "prod_multi_users_no_workaround",
  "prod_bug_no_workaround",
  "multi_users_affected",
  "kw_critical_outage",
  "kw_security_indicator",
  "kw_data_loss_indicator",
  "kw_major_impact",
  "kw_bug_indicator",
] as const;

export type SupportSeverityReasonCode = (typeof SUPPORT_SEVERITY_REASON_CODES)[number];
export const SupportSeverityReasonCodeSchema = z.enum(SUPPORT_SEVERITY_REASON_CODES);

export const SupportSlaTargetSchema = z
  .object({
    first_response_minutes: z.number().int().positive(),
    update_interval_minutes: z.number().int().positive(),
  })
  .strict();

export type SupportSlaTarget = z.infer<typeof SupportSlaTargetSchema>;

/**
 * Default SLA targets per severity (Owner approved, D-2026-12-09-02).
 * See `docs/operations/SUPPORT_SEVERITY.md` for Owner approval questions.
 */
export const DEFAULT_SUPPORT_SLA_TARGETS: Readonly<Record<SupportSeverity, SupportSlaTarget>> = {
  SEV1: { first_response_minutes: 15, update_interval_minutes: 30 },
  SEV2: { first_response_minutes: 60, update_interval_minutes: 120 },
  SEV3: { first_response_minutes: 240, update_interval_minutes: 1440 },
  SEV4: { first_response_minutes: 1440, update_interval_minutes: 4320 },
};

const BoundedTitleSchema = rejectNullBytes(
  z
    .string()
    .transform((v) => v.trim())
    .pipe(
      z
        .string()
        .min(1, "title is required")
        .max(
          SUPPORT_TICKET_TITLE_MAX_CHARS,
          `title: at most ${SUPPORT_TICKET_TITLE_MAX_CHARS} characters`,
        ),
    ),
);

const BoundedDescriptionSchema = rejectNullBytes(
  z
    .string()
    .transform((v) => v.trim())
    .pipe(
      z
        .string()
        .min(1, "description is required")
        .max(
          SUPPORT_TICKET_DESCRIPTION_MAX_CHARS,
          `description: at most ${SUPPORT_TICKET_DESCRIPTION_MAX_CHARS} characters`,
        ),
    ),
);

export const SupportSeverityInputSchema = z
  .object({
    kind: SupportTicketKindSchema,
    triage_category: SupportTriageCategorySchema.optional(),
    title: BoundedTitleSchema,
    description: BoundedDescriptionSchema,
    affected_users_estimate: z
      .number()
      .int()
      .min(0, "affected_users_estimate must be >= 0")
      .refine(Number.isSafeInteger, "affected_users_estimate must be a safe integer")
      .optional(),
    data_loss_reported: z.boolean().optional(),
    security_reported: z.boolean().optional(),
    workaround_available: z.boolean().optional(),
    production: z.boolean().optional(),
    payment_or_billing: z.boolean().optional(),
  })
  .strict();

export type SupportSeverityInput = z.input<typeof SupportSeverityInputSchema>;
export type ParsedSupportSeverityInput = z.infer<typeof SupportSeverityInputSchema>;

export const SupportSeveritySuggestionSchema = z
  .object({
    suggested: SupportSeveritySchema,
    reasons: z.array(SupportSeverityReasonCodeSchema).min(1),
    slaTargets: SupportSlaTargetSchema,
    hotfixEligible: z.boolean(),
    requiresHuman: z.literal(true),
  })
  .strict();

export type SupportSeveritySuggestion = z.infer<typeof SupportSeveritySuggestionSchema>;

const OverrideReasonSchema = rejectNullBytes(
  z
    .string()
    .transform((v) => v.trim())
    .pipe(
      z
        .string()
        .min(
          SUPPORT_SEVERITY_OVERRIDE_REASON_MIN_CHARS,
          `reason: at least ${SUPPORT_SEVERITY_OVERRIDE_REASON_MIN_CHARS} characters`,
        )
        .max(
          SUPPORT_SEVERITY_OVERRIDE_REASON_MAX_CHARS,
          `reason: at most ${SUPPORT_SEVERITY_OVERRIDE_REASON_MAX_CHARS} characters`,
        ),
    ),
);

export const SupportSeverityOverrideInputSchema = z
  .object({
    github_user_id: z
      .number()
      .int()
      .positive("github_user_id must be a positive integer")
      .refine(Number.isSafeInteger, "github_user_id must be a safe integer"),
    severity: SupportSeveritySchema,
    reason: OverrideReasonSchema,
  })
  .strict();

export type SupportSeverityOverrideInput = z.input<typeof SupportSeverityOverrideInputSchema>;

export const SupportSeverityOverrideResultSchema = z
  .object({
    suggested: SupportSeveritySchema,
    selected: SupportSeveritySchema,
    overridden: z.boolean(),
    reasons: z.array(SupportSeverityReasonCodeSchema).min(1),
    slaTargets: SupportSlaTargetSchema,
    suggestedSlaTargets: SupportSlaTargetSchema,
    hotfixEligible: z.boolean(),
    suggestedHotfixEligible: z.boolean(),
    overrideReason: OverrideReasonSchema,
    decidedByGithubUserId: z.number().int().positive(),
    requiresHuman: z.literal(true),
  })
  .strict();

export type SupportSeverityOverrideResult = z.infer<typeof SupportSeverityOverrideResultSchema>;

export interface SupportSeverityRuleDescriptor {
  readonly id: SupportSeverityReasonCode;
  readonly minSeverity: SupportSeverity;
  readonly source: "baseline" | "triage" | "structured_signal" | "keyword";
  readonly description: string;
}

/**
 * Authoritative rules table mirrored in `docs/operations/SUPPORT_SEVERITY.md`.
 * Every rule can only raise severity (monotonic towards SEV1), never downgrade.
 */
export const SUPPORT_SEVERITY_RULES_TABLE: readonly SupportSeverityRuleDescriptor[] = [
  {
    id: "baseline_question_or_feature",
    minSeverity: "SEV4",
    source: "baseline",
    description: "kind is question or feature",
  },
  {
    id: "baseline_bug",
    minSeverity: "SEV3",
    source: "baseline",
    description: "kind is bug",
  },
  {
    id: "triage_category_bug",
    minSeverity: "SEV3",
    source: "triage",
    description: "triage_category is bug",
  },
  {
    id: "triage_category_security",
    minSeverity: "SEV2",
    source: "triage",
    description: "triage_category is security (floor SEV2)",
  },
  {
    id: "security_reported_floor",
    minSeverity: "SEV2",
    source: "structured_signal",
    description: "security_reported is true (floor SEV2, never lower)",
  },
  {
    id: "security_production_unmitigated",
    minSeverity: "SEV1",
    source: "structured_signal",
    description: "security_reported is true AND production is true AND workaround_available !== true",
  },
  {
    id: "data_loss_reported_floor",
    minSeverity: "SEV2",
    source: "structured_signal",
    description: "data_loss_reported is true (floor SEV2, never lower)",
  },
  {
    id: "data_loss_production_no_workaround",
    minSeverity: "SEV1",
    source: "structured_signal",
    description: "data_loss_reported is true AND production is true AND workaround_available === false",
  },
  {
    id: "payment_production_no_workaround",
    minSeverity: "SEV1",
    source: "structured_signal",
    description: "payment_or_billing is true AND production is true AND workaround_available === false",
  },
  {
    id: "payment_production_with_workaround",
    minSeverity: "SEV2",
    source: "structured_signal",
    description: "payment_or_billing is true AND production is true AND workaround_available !== false",
  },
  {
    id: "payment_non_production",
    minSeverity: "SEV3",
    source: "structured_signal",
    description: "payment_or_billing is true AND production !== true",
  },
  {
    id: "prod_mass_outage_no_workaround",
    minSeverity: "SEV1",
    source: "structured_signal",
    description: "production is true AND affected_users_estimate >= 100 AND workaround_available === false",
  },
  {
    id: "mass_users_affected",
    minSeverity: "SEV2",
    source: "structured_signal",
    description: "affected_users_estimate >= 100",
  },
  {
    id: "prod_multi_users_no_workaround",
    minSeverity: "SEV2",
    source: "structured_signal",
    description: "production is true AND affected_users_estimate >= 10 AND workaround_available === false",
  },
  {
    id: "prod_bug_no_workaround",
    minSeverity: "SEV2",
    source: "structured_signal",
    description: "kind === bug AND production is true AND workaround_available === false",
  },
  {
    id: "multi_users_affected",
    minSeverity: "SEV3",
    source: "structured_signal",
    description: "affected_users_estimate >= 2",
  },
  {
    id: "kw_critical_outage",
    minSeverity: "SEV2",
    source: "keyword",
    description:
      "title/description matches critical outage keywords (vi/en, normalized); capped at SEV2 (D-2026-12-09-03): SEV1 needs structured signals",
  },
  {
    id: "kw_security_indicator",
    minSeverity: "SEV2",
    source: "keyword",
    description: "title/description matches security incident keywords (vi/en, normalized; floor SEV2)",
  },
  {
    id: "kw_data_loss_indicator",
    minSeverity: "SEV2",
    source: "keyword",
    description: "title/description matches data loss keywords (vi/en, normalized; floor SEV2)",
  },
  {
    id: "kw_major_impact",
    minSeverity: "SEV2",
    source: "keyword",
    description: "title/description matches major impact / 500 / login / billing failure keywords",
  },
  {
    id: "kw_bug_indicator",
    minSeverity: "SEV3",
    source: "keyword",
    description: "title/description matches standard bug/error keywords (never downgrades)",
  },
];

export interface SupportSeverityKeywordRule {
  readonly id: Extract<
    SupportSeverityReasonCode,
    | "kw_critical_outage"
    | "kw_security_indicator"
    | "kw_data_loss_indicator"
    | "kw_major_impact"
    | "kw_bug_indicator"
  >;
  readonly minSeverity: SupportSeverity;
  readonly keywords: readonly string[];
}

export const SUPPORT_SEVERITY_KEYWORD_RULES: readonly SupportSeverityKeywordRule[] = [
  {
    id: "kw_critical_outage",
    minSeverity: "SEV2",
    keywords: [
      "sập toàn bộ",
      "toàn bộ hệ thống",
      "hệ thống sập",
      "ngừng hoạt động hoàn toàn",
      "mất toàn bộ dữ liệu",
      "không thể xuất hóa đơn hàng loạt",
      "không thể thanh toán hàng loạt",
      "system down",
      "production down",
      "complete outage",
      "critical outage",
      "total outage",
      "database wiped",
      "sev1",
      "p0 incident",
    ],
  },
  {
    id: "kw_security_indicator",
    minSeverity: "SEV2",
    keywords: [
      "lộ dữ liệu",
      "rò rỉ dữ liệu",
      "lộ thông tin",
      "rò rỉ thông tin",
      "lộ mật khẩu",
      "rò rỉ mật khẩu",
      "lộ token",
      "rò rỉ token",
      "lộ api key",
      "bị hack",
      "truy cập trái phép",
      "chiếm quyền",
      "lỗ hổng bảo mật",
      "vi phạm bảo mật",
      "sự cố bảo mật",
      "xem dữ liệu công ty khác",
      "xem dữ liệu người khác",
      "lẫn dữ liệu tenant",
      "data leak",
      "data breach",
      "leaked password",
      "leaked token",
      "leaked api key",
      "exposed secret",
      "unauthorized access",
      "account takeover",
      "security incident",
      "security breach",
      "security vulnerability",
      "privilege escalation",
      "sql injection",
      "xss",
      "cross-tenant",
    ],
  },
  {
    id: "kw_data_loss_indicator",
    minSeverity: "SEV2",
    keywords: [
      "mất dữ liệu",
      "dữ liệu bị mất",
      "dữ liệu biến mất",
      "hỏng dữ liệu",
      "data loss",
      "lost data",
      "corrupted data",
      "missing records",
    ],
  },
  {
    id: "kw_major_impact",
    minSeverity: "SEV2",
    keywords: [
      "lỗi 500",
      "http 500",
      "màn hình trắng",
      "không đăng nhập được",
      "lỗi đăng nhập",
      "đăng nhập thất bại",
      "lỗi thanh toán",
      "không thanh toán được",
      "lỗi nghiêm trọng",
      "502 bad gateway",
      "service unavailable",
      "internal server error",
      "white screen",
      "cannot login",
      "cannot log in",
      "unable to login",
      "login failed",
      "payment failed",
      "billing error",
      "major outage",
      "sev2",
    ],
  },
  {
    id: "kw_bug_indicator",
    minSeverity: "SEV3",
    keywords: [
      "bị lỗi",
      "gặp lỗi",
      "lỗi hệ thống",
      "không bấm được",
      "nút không hoạt động",
      "không lưu được",
      "lưu thất bại",
      "không tải được",
      "hiển thị sai",
      "tính sai",
      "treo ứng dụng",
      "văng app",
      "bug",
      "crashed",
      "crash",
      "does not work",
      "doesn't work",
      "not working",
      "broken button",
      "fails to save",
      "failed to load",
      "unhandled exception",
    ],
  },
];

const SEVERITY_RANK: Readonly<Record<SupportSeverity, number>> = {
  SEV1: 1,
  SEV2: 2,
  SEV3: 3,
  SEV4: 4,
};

function matchesAnyKeyword(normalizedText: string, keywords: readonly string[]): boolean {
  if (normalizedText.length === 0) return false;
  for (const rawKeyword of keywords) {
    const normalizedKeyword = normalizeTriageText(rawKeyword);
    if (normalizedKeyword.length === 0) continue;
    const escaped = escapeRegExp(normalizedKeyword);
    const pattern = new RegExp(`(?:^|[^\\p{L}\\p{N}_])(?:${escaped})(?=$|[^\\p{L}\\p{N}_])`, "u");
    if (pattern.test(normalizedText)) {
      return true;
    }
  }
  return false;
}

function escalateSeverity(
  state: { suggested: SupportSeverity; reasons: SupportSeverityReasonCode[] },
  minSeverity: SupportSeverity,
  reason: SupportSeverityReasonCode,
): void {
  if (!state.reasons.includes(reason)) {
    state.reasons.push(reason);
  }
  // Monotonic escalation only: never downgrade an already higher severity (smaller rank).
  if (SEVERITY_RANK[minSeverity] < SEVERITY_RANK[state.suggested]) {
    state.suggested = minSeverity;
  }
}

/** Returns true only for SEV1 and SEV2; eligibility still requires separate Owner approval per policy §7. */
export function isHotfixEligibleSeverity(severity: SupportSeverity): boolean {
  return severity === "SEV1" || severity === "SEV2";
}

/**
 * Pure deterministic severity + SLA suggestion function (advisory only, requiresHuman is always true).
 */
export function suggestSeverity(input: SupportSeverityInput): SupportSeveritySuggestion {
  const parsed = SupportSeverityInputSchema.parse(input);
  const state: { suggested: SupportSeverity; reasons: SupportSeverityReasonCode[] } = {
    suggested: "SEV4",
    reasons: [],
  };

  // 1. Baseline from ticket kind
  if (parsed.kind === "bug") {
    escalateSeverity(state, "SEV3", "baseline_bug");
  } else {
    escalateSeverity(state, "SEV4", "baseline_question_or_feature");
  }

  // 2. Triage category signals (never downgrade)
  if (parsed.triage_category === "bug") {
    escalateSeverity(state, "SEV3", "triage_category_bug");
  } else if (parsed.triage_category === "security") {
    escalateSeverity(state, "SEV2", "triage_category_security");
  }

  // 3. Structured security & data-loss floors (never lower than SEV2)
  if (parsed.security_reported === true) {
    escalateSeverity(state, "SEV2", "security_reported_floor");
    if (parsed.production === true && parsed.workaround_available !== true) {
      escalateSeverity(state, "SEV1", "security_production_unmitigated");
    }
  }

  if (parsed.data_loss_reported === true) {
    escalateSeverity(state, "SEV2", "data_loss_reported_floor");
    if (parsed.production === true && parsed.workaround_available === false) {
      escalateSeverity(state, "SEV1", "data_loss_production_no_workaround");
    }
  }

  // 4. Structured payment/billing signals
  if (parsed.payment_or_billing === true) {
    if (parsed.production === true) {
      if (parsed.workaround_available === false) {
        escalateSeverity(state, "SEV1", "payment_production_no_workaround");
      } else {
        escalateSeverity(state, "SEV2", "payment_production_with_workaround");
      }
    } else {
      escalateSeverity(state, "SEV3", "payment_non_production");
    }
  }

  // 5. Structured blast-radius / production workaround signals
  const affectedUsers = parsed.affected_users_estimate ?? 0;
  if (
    parsed.production === true &&
    affectedUsers >= 100 &&
    parsed.workaround_available === false
  ) {
    escalateSeverity(state, "SEV1", "prod_mass_outage_no_workaround");
  }
  if (affectedUsers >= 100) {
    escalateSeverity(state, "SEV2", "mass_users_affected");
  }
  if (
    parsed.production === true &&
    affectedUsers >= 10 &&
    parsed.workaround_available === false
  ) {
    escalateSeverity(state, "SEV2", "prod_multi_users_no_workaround");
  }
  if (
    parsed.kind === "bug" &&
    parsed.production === true &&
    parsed.workaround_available === false
  ) {
    escalateSeverity(state, "SEV2", "prod_bug_no_workaround");
  }
  if (affectedUsers >= 2) {
    escalateSeverity(state, "SEV3", "multi_users_affected");
  }

  // 6. Monotonic keyword escalations (vi/en, normalized; keywords can only upgrade, never downgrade)
  const normalizedText = normalizeTriageText(`${parsed.title} ${parsed.description}`);
  for (const kwRule of SUPPORT_SEVERITY_KEYWORD_RULES) {
    if (matchesAnyKeyword(normalizedText, kwRule.keywords)) {
      escalateSeverity(state, kwRule.minSeverity, kwRule.id);
    }
  }

  return SupportSeveritySuggestionSchema.parse({
    suggested: state.suggested,
    reasons: state.reasons,
    slaTargets: { ...DEFAULT_SUPPORT_SLA_TARGETS[state.suggested] },
    hotfixEligible: isHotfixEligibleSeverity(state.suggested),
    requiresHuman: true,
  });
}

/**
 * Pure human override recorder: preserves the original suggested severity alongside the human-selected severity.
 */
export function applyHumanSeverityOverride(
  suggestion: SupportSeveritySuggestion,
  override: SupportSeverityOverrideInput,
): SupportSeverityOverrideResult {
  const parsedSuggestion = SupportSeveritySuggestionSchema.parse(suggestion);
  const parsedOverride = SupportSeverityOverrideInputSchema.parse(override);

  return SupportSeverityOverrideResultSchema.parse({
    suggested: parsedSuggestion.suggested,
    selected: parsedOverride.severity,
    overridden: parsedOverride.severity !== parsedSuggestion.suggested,
    reasons: [...parsedSuggestion.reasons],
    slaTargets: { ...DEFAULT_SUPPORT_SLA_TARGETS[parsedOverride.severity] },
    suggestedSlaTargets: { ...parsedSuggestion.slaTargets },
    hotfixEligible: isHotfixEligibleSeverity(parsedOverride.severity),
    suggestedHotfixEligible: parsedSuggestion.hotfixEligible,
    overrideReason: parsedOverride.reason,
    decidedByGithubUserId: parsedOverride.github_user_id,
    requiresHuman: true,
  });
}
