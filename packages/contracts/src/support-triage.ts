import { z } from "zod";

/**
 * Pure rule-based Support Triage contracts and classifier (P8-05A).
 * - Advisory only (PACE policy §6): never closes tickets, downgrades severity, or auto-replies.
 * - Pure functions, no LLM/network/node:* imports (safe for both browser and server bundles).
 */

export const SUPPORT_TRIAGE_TEXT_MAX_CHARS = 8000;

export const SUPPORT_TRIAGE_CATEGORIES = [
  "faq",
  "user_error",
  "bug",
  "feature_request",
  "security",
  "unknown",
] as const;

export const SUPPORT_TRIAGE_SCORABLE_CATEGORIES = [
  "faq",
  "user_error",
  "bug",
  "feature_request",
  "security",
] as const;

export const DEFAULT_SUPPORT_TRIAGE_MIN_SCORE_MARGIN = 0.75;
export const DEFAULT_SUPPORT_TRIAGE_MIN_CONFIDENCE = 0.5;

export const SupportTriageLocaleSchema = z.enum(["vi", "en"]);
export type SupportTriageLocale = z.infer<typeof SupportTriageLocaleSchema>;

export const SupportTriageCategorySchema = z.enum(SUPPORT_TRIAGE_CATEGORIES);
export type SupportTriageCategory = z.infer<typeof SupportTriageCategorySchema>;

export const SupportTriageScorableCategorySchema = z.enum(SUPPORT_TRIAGE_SCORABLE_CATEGORIES);
export type SupportTriageScorableCategory = z.infer<typeof SupportTriageScorableCategorySchema>;

export const SupportTriageInputSchema = z
  .object({
    text: z
      .string()
      .transform((value) =>
        value.length > SUPPORT_TRIAGE_TEXT_MAX_CHARS
          ? value.slice(0, SUPPORT_TRIAGE_TEXT_MAX_CHARS)
          : value,
      ),
    hasEvidence: z.boolean(),
    product: z.string().trim().min(1, "product is required").max(128),
    locale: SupportTriageLocaleSchema,
  })
  .strict();

export type SupportTriageInput = z.input<typeof SupportTriageInputSchema>;

export const SupportTriageOutputSchema = z
  .object({
    category: SupportTriageCategorySchema,
    confidence: z.number().min(0).max(1),
    matchedRuleIds: z.array(z.string().min(1)),
    escalate: z.boolean(),
    escalationReasons: z.array(z.string().min(1)),
    requiresHuman: z.literal(true),
  })
  .strict();

export type SupportTriageOutput = z.infer<typeof SupportTriageOutputSchema>;

export const SupportTriageRuleSchema = z
  .object({
    id: z.string().min(1).max(64),
    category: SupportTriageScorableCategorySchema,
    keywords: z.array(z.string().min(1).max(120)).min(1).max(100),
    weight: z.number().positive().max(10).default(1),
    alwaysEscalate: z.boolean().default(false),
    escalationReason: z.string().min(1).max(64).optional(),
  })
  .strict();

export type SupportTriageRule = z.infer<typeof SupportTriageRuleSchema>;

export const SupportTriageUrgentRuleSchema = z
  .object({
    id: z.string().min(1).max(64),
    keywords: z.array(z.string().min(1).max(120)).min(1).max(100),
    escalationReason: z.string().min(1).max(64).default("urgent_condition"),
  })
  .strict();

export type SupportTriageUrgentRule = z.infer<typeof SupportTriageUrgentRuleSchema>;

export const SupportTriageRulesSchema = z
  .object({
    version: z.string().min(1).max(32),
    minScoreMargin: z
      .number()
      .nonnegative()
      .max(10)
      .default(DEFAULT_SUPPORT_TRIAGE_MIN_SCORE_MARGIN),
    minConfidence: z.number().min(0).max(1).default(DEFAULT_SUPPORT_TRIAGE_MIN_CONFIDENCE),
    categoryRules: z.array(SupportTriageRuleSchema).min(1),
    urgentRules: z.array(SupportTriageUrgentRuleSchema).default([]),
  })
  .strict();

export type SupportTriageRules = z.infer<typeof SupportTriageRulesSchema>;
export type SupportTriageRulesInput = z.input<typeof SupportTriageRulesSchema>;

export const DEFAULT_SUPPORT_TRIAGE_RULES: SupportTriageRules = SupportTriageRulesSchema.parse({
  version: "2026-12-08.1",
  minScoreMargin: DEFAULT_SUPPORT_TRIAGE_MIN_SCORE_MARGIN,
  minConfidence: DEFAULT_SUPPORT_TRIAGE_MIN_CONFIDENCE,
  categoryRules: [
    // Security rules (always override other categories and always escalate)
    {
      id: "sec-data-leak",
      category: "security",
      weight: 1.5,
      alwaysEscalate: true,
      escalationReason: "security_rule_matched",
      keywords: [
        "lộ dữ liệu",
        "rò rỉ dữ liệu",
        "lộ thông tin",
        "rò rỉ thông tin",
        "data leak",
        "data breach",
        "exposed data",
        "pii leak",
        "personal data exposed",
      ],
    },
    {
      id: "sec-credential-exposure",
      category: "security",
      weight: 1.5,
      alwaysEscalate: true,
      escalationReason: "security_rule_matched",
      keywords: [
        "lộ mật khẩu",
        "rò rỉ mật khẩu",
        "mật khẩu bị lộ",
        "lấy cắp mật khẩu",
        "lộ token",
        "rò rỉ token",
        "lộ api key",
        "password leak",
        "leaked password",
        "exposed secret",
        "leaked token",
        "leaked api key",
        "plaintext password",
      ],
    },
    {
      id: "sec-unauthorized-access",
      category: "security",
      weight: 1.5,
      alwaysEscalate: true,
      escalationReason: "security_rule_matched",
      keywords: [
        "bị hack",
        "tấn công",
        "truy cập trái phép",
        "chiếm quyền",
        "xâm nhập",
        "lỗ hổng bảo mật",
        "vi phạm bảo mật",
        "sự cố bảo mật",
        "unauthorized access",
        "account takeover",
        "hacked",
        "security incident",
        "security breach",
        "security vulnerability",
        "privilege escalation",
        "bypass auth",
        "authentication bypass",
      ],
    },
    {
      id: "sec-injection-xss",
      category: "security",
      weight: 1.5,
      alwaysEscalate: true,
      escalationReason: "security_rule_matched",
      keywords: [
        "sql injection",
        "xss",
        "cross-site scripting",
        "csrf",
        "rce",
        "command injection",
        "ssrf",
        "mã độc",
        "tiêm mã",
      ],
    },
    {
      id: "sec-tenant-isolation",
      category: "security",
      weight: 1.5,
      alwaysEscalate: true,
      escalationReason: "security_rule_matched",
      keywords: [
        "xem dữ liệu công ty khác",
        "xem dữ liệu người khác",
        "lẫn dữ liệu tenant",
        "cross-tenant",
        "cross tenant",
        "other tenant data",
        "wrong tenant",
      ],
    },

    // Bug rules
    {
      id: "bug-crash-error",
      category: "bug",
      weight: 1,
      keywords: [
        "bị lỗi",
        "gặp lỗi",
        "lỗi hệ thống",
        "lỗi 500",
        "http 500",
        "màn hình trắng",
        "treo ứng dụng",
        "đứng máy",
        "văng app",
        "bị văng",
        "crash",
        "crashed",
        "internal server error",
        "white screen",
        "unhandled exception",
        "stack trace",
        "bug",
      ],
    },
    {
      id: "bug-broken-action",
      category: "bug",
      weight: 1,
      keywords: [
        "không bấm được",
        "nút không hoạt động",
        "không lưu được",
        "lưu thất bại",
        "không tải được",
        "tải trang lỗi",
        "hiển thị sai",
        "tính sai",
        "sai số liệu",
        "broken button",
        "does not work",
        "doesn't work",
        "not working",
        "fails to save",
        "failed to load",
        "calculation error",
      ],
    },
    {
      id: "bug-login-outage",
      category: "bug",
      weight: 1,
      keywords: [
        "không đăng nhập được",
        "lỗi đăng nhập",
        "đăng nhập thất bại",
        "login failed",
        "cannot log in",
        "cannot login",
        "unable to login",
        "service unavailable",
        "502 bad gateway",
        "503",
        "production down",
        "complete outage",
      ],
    },
    {
      id: "bug-data-corruption",
      category: "bug",
      weight: 1.2,
      keywords: [
        "mất dữ liệu",
        "dữ liệu bị mất",
        "dữ liệu biến mất",
        "data loss",
        "lost data",
        "missing records",
        "corrupted data",
      ],
    },

    // User-error rules
    {
      id: "user-error-input",
      category: "user_error",
      weight: 1,
      keywords: [
        "nhập sai",
        "gõ sai",
        "sai mật khẩu",
        "sai định dạng",
        "quên chọn",
        "chưa điền",
        "lỡ xóa",
        "xóa nhầm",
        "thao tác nhầm",
        "bấm nhầm",
        "wrong password",
        "typo",
        "invalid format",
        "accidentally deleted",
        "clicked by mistake",
        "forgot to select",
        "misconfigured",
      ],
    },
    {
      id: "user-error-permission-state",
      category: "user_error",
      weight: 1,
      keywords: [
        "chưa được cấp quyền",
        "tài khoản bị khóa",
        "nhập sai nhiều lần",
        "hết hạn phiên",
        "quên bật",
        "chưa kích hoạt",
        "account locked",
        "too many attempts",
        "session expired",
        "not activated",
      ],
    },

    // FAQ rules
    {
      id: "faq-howto",
      category: "faq",
      weight: 1,
      keywords: [
        "làm sao để",
        "làm thế nào để",
        "cách để",
        "hướng dẫn",
        "tài liệu hướng dẫn",
        "ở đâu",
        "xem ở đâu",
        "cài đặt như thế nào",
        "how to",
        "how do i",
        "how can i",
        "where can i find",
        "documentation",
        "user guide",
        "tutorial",
        "faq",
      ],
    },
    {
      id: "faq-account-general",
      category: "faq",
      weight: 1,
      keywords: [
        "quên mật khẩu",
        "đổi mật khẩu",
        "đổi ngôn ngữ",
        "bật 2fa",
        "bật bảo mật 2 lớp",
        "giờ làm việc",
        "bảng giá",
        "gói cước",
        "forgot password",
        "reset password",
        "change password",
        "change language",
        "pricing",
        "subscription plan",
      ],
    },

    // Feature-request rules
    {
      id: "feature-request-proposal",
      category: "feature_request",
      weight: 1,
      keywords: [
        "đề xuất",
        "góp ý",
        "tính năng mới",
        "thêm tính năng",
        "bổ sung tính năng",
        "mong muốn có",
        "cần thêm chức năng",
        "feature request",
        "new feature",
        "enhancement",
        "suggestion",
        "would be great if",
        "please add",
      ],
    },
    {
      id: "feature-request-improvement",
      category: "feature_request",
      weight: 1,
      keywords: [
        "cải tiến",
        "nâng cấp giao diện",
        "tối ưu quy trình",
        "roadmap",
        "wishlist",
        "improve ux",
        "ui improvement",
      ],
    },
  ],
  urgentRules: [
    {
      id: "urgent-data-loss",
      escalationReason: "urgent_data_loss",
      keywords: [
        "mất dữ liệu",
        "dữ liệu bị mất",
        "toàn bộ dữ liệu biến mất",
        "data loss",
        "lost all data",
        "database wiped",
      ],
    },
    {
      id: "urgent-mass-outage",
      escalationReason: "urgent_mass_outage",
      keywords: [
        "toàn bộ hệ thống",
        "hệ thống sập",
        "sập toàn bộ",
        "không đăng nhập được hàng loạt",
        "hàng loạt người dùng",
        "tất cả nhân viên không vào được",
        "system down",
        "complete outage",
        "entire system",
        "all users affected",
        "mass login failure",
        "production down",
      ],
    },
    {
      id: "urgent-production-blocker",
      escalationReason: "urgent_production_blocker",
      keywords: [
        "ngừng hoạt động hoàn toàn",
        "không thể xuất hóa đơn hàng loạt",
        "critical outage",
        "sev1",
        "p0 incident",
      ],
    },
  ],
});

/** Escape all RegExp metacharacters so untrusted rule literals cannot alter regex semantics. */
export function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Normalize text for deterministic matching:
 * lowercase, strip Vietnamese/Unicode diacritics (including đ -> d), collapse whitespace.
 */
export function normalizeTriageText(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d")
    .replace(/\s+/g, " ")
    .trim();
}

function ruleMatchesNormalizedText(normalizedText: string, keywords: readonly string[]): boolean {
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

function roundConfidence(value: number): number {
  const clamped = Math.max(0, Math.min(1, value));
  return Math.round(clamped * 10000) / 10000;
}

function addReason(reasons: string[], reason: string): void {
  if (!reasons.includes(reason)) {
    reasons.push(reason);
  }
}

/**
 * Pure, deterministic rule-based support triage classifier.
 * Treats `input.text` strictly as untrusted data: truncates to 8000 chars and never evaluates it.
 */
export function triageSupportReport(
  input: SupportTriageInput,
  rules: SupportTriageRulesInput = DEFAULT_SUPPORT_TRIAGE_RULES,
): SupportTriageOutput {
  const parsedInput = SupportTriageInputSchema.parse(input);
  const parsedRules = SupportTriageRulesSchema.parse(rules);

  const normalizedText = normalizeTriageText(parsedInput.text);
  const matchedRuleIds: string[] = [];
  const escalationReasons: string[] = [];

  const categoryScores: Record<SupportTriageScorableCategory, number> = {
    faq: 0,
    user_error: 0,
    bug: 0,
    feature_request: 0,
    security: 0,
  };

  let matchedSecurityCount = 0;

  for (const rule of parsedRules.categoryRules) {
    if (!ruleMatchesNormalizedText(normalizedText, rule.keywords)) continue;
    if (!matchedRuleIds.includes(rule.id)) {
      matchedRuleIds.push(rule.id);
    }
    categoryScores[rule.category] += rule.weight;
    if (rule.category === "security") {
      matchedSecurityCount += 1;
    }
    if (rule.alwaysEscalate) {
      addReason(escalationReasons, rule.escalationReason ?? `rule_${rule.id}`);
    }
  }

  for (const urgentRule of parsedRules.urgentRules) {
    if (!ruleMatchesNormalizedText(normalizedText, urgentRule.keywords)) continue;
    if (!matchedRuleIds.includes(urgentRule.id)) {
      matchedRuleIds.push(urgentRule.id);
    }
    addReason(escalationReasons, urgentRule.escalationReason);
  }

  // Security always overrides all other categories and always escalates.
  if (categoryScores.security > 0) {
    addReason(escalationReasons, "security_rule_matched");
    const securityConfidence = roundConfidence(
      0.8 +
        Math.min(0.14, Math.max(0, matchedSecurityCount - 1) * 0.05) +
        (parsedInput.hasEvidence ? 0.05 : 0),
    );
    return SupportTriageOutputSchema.parse({
      category: "security",
      confidence: securityConfidence,
      matchedRuleIds,
      escalate: true,
      escalationReasons,
      requiresHuman: true,
    });
  }

  const nonSecurityEntries: Array<[SupportTriageScorableCategory, number]> = [
    ["faq", categoryScores.faq],
    ["user_error", categoryScores.user_error],
    ["bug", categoryScores.bug],
    ["feature_request", categoryScores.feature_request],
  ];
  nonSecurityEntries.sort((a, b) => b[1] - a[1]);

  const topEntry = nonSecurityEntries[0]!;
  const secondEntry = nonSecurityEntries[1]!;
  const topCategory = topEntry[0];
  const topScore = topEntry[1];
  const secondScore = secondEntry[1];
  const totalNonSecurityScore = nonSecurityEntries.reduce((sum, [, score]) => sum + score, 0);

  if (topScore === 0) {
    addReason(escalationReasons, "low_confidence");
    return SupportTriageOutputSchema.parse({
      category: "unknown",
      confidence: 0,
      matchedRuleIds,
      escalate: true,
      escalationReasons,
      requiresHuman: true,
    });
  }

  const margin = topScore - secondScore;
  if (margin < parsedRules.minScoreMargin) {
    addReason(escalationReasons, "low_confidence");
    const closeConfidence = roundConfidence(0.2 + 0.15 * (margin / Math.max(topScore, 1)));
    return SupportTriageOutputSchema.parse({
      category: "unknown",
      confidence: closeConfidence,
      matchedRuleIds,
      escalate: true,
      escalationReasons,
      requiresHuman: true,
    });
  }

  const dominance = totalNonSecurityScore > 0 ? margin / totalNonSecurityScore : 0;
  const strength = Math.min(1, topScore / 2);
  const evidenceBonus = parsedInput.hasEvidence ? 0.05 : 0;
  const computedConfidence = roundConfidence(0.45 + 0.3 * dominance + 0.2 * strength + evidenceBonus);

  if (computedConfidence < parsedRules.minConfidence) {
    addReason(escalationReasons, "low_confidence");
    return SupportTriageOutputSchema.parse({
      category: "unknown",
      confidence: computedConfidence,
      matchedRuleIds,
      escalate: true,
      escalationReasons,
      requiresHuman: true,
    });
  }

  // Owner decision 08/12/2026 (#169 Q2): a bug report without evidence is escalated to a human.
  if (topCategory === "bug" && !parsedInput.hasEvidence) {
    addReason(escalationReasons, "bug_missing_evidence");
  }

  return SupportTriageOutputSchema.parse({
    category: topCategory,
    confidence: computedConfidence,
    matchedRuleIds,
    escalate: escalationReasons.length > 0,
    escalationReasons,
    requiresHuman: true,
  });
}
