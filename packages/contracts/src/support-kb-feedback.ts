import { z } from "zod";
import { rejectNullBytes } from "./common";
import { compareSemver, isDocApplicable, parseSemver } from "./support-kb";
import { SupportProductSlugSchema, SupportSemverSchema } from "./support-registry";

/**
 * Pure Support KB edit proposal contracts from CSKH feedback (P9-06A).
 * - Proposal-only (never edits KB content directly and never generates KB text from ticket data).
 * - `requiresHuman` is always `true`.
 * - Pure functions, no AI/network/DB/node:* imports (safe for both browser and server bundles).
 */

export const KB_FEEDBACK_CONTENT_MAX_CHARS = 50_000;
export const KB_FEEDBACK_EXCERPT_MAX_CHARS = 2_000;
export const KB_FEEDBACK_RELEASE_VERSION_MAX_CHARS = 128;
export const KB_FEEDBACK_VERSION_LIST_MAX_ITEMS = 100;

export const UNTRUSTED_FEEDBACK_BANNER =
  "UNTRUSTED FEEDBACK — do not copy into KB without verification" as const;

const ZERO_WIDTH_SPACE = "\u200B";

export const KB_FEEDBACK_KINDS = [
  "missing_step",
  "outdated_step",
  "unclear",
  "wrong_version",
] as const;
export type KbFeedbackKind = (typeof KB_FEEDBACK_KINDS)[number];
export const KbFeedbackKindSchema = z.enum(KB_FEEDBACK_KINDS);

export const KB_FEEDBACK_WARNING_CODES = [
  "version_not_covered",
  "contains_command_or_url",
] as const;
export type KbFeedbackWarningCode = (typeof KB_FEEDBACK_WARNING_CODES)[number];
export const KbFeedbackWarningCodeSchema = z.enum(KB_FEEDBACK_WARNING_CODES);

export const KB_FEEDBACK_REJECT_REASONS = [
  "product_mismatch",
  "secret_like_content",
] as const;
export type KbFeedbackRejectReason = (typeof KB_FEEDBACK_REJECT_REASONS)[number];
export const KbFeedbackRejectReasonSchema = z.enum(KB_FEEDBACK_REJECT_REASONS);

export const KB_FEEDBACK_REVIEWER_NOTE_CODES = [
  "review_missing_step",
  "review_outdated_step",
  "review_unclear_wording",
  "review_version_applicability",
  "verify_against_product_code_or_release",
  "author_new_revision_via_p8_03a_workflow",
  "check_target_release_version_bounds",
  "verify_commands_and_urls_independently",
  "confirm_affected_release_version",
] as const;
export type KbFeedbackReviewerNoteCode = (typeof KB_FEEDBACK_REVIEWER_NOTE_CODES)[number];
export const KbFeedbackReviewerNoteCodeSchema = z.enum(KB_FEEDBACK_REVIEWER_NOTE_CODES);

const KIND_TO_REVIEWER_NOTE: Readonly<Record<KbFeedbackKind, KbFeedbackReviewerNoteCode>> = {
  missing_step: "review_missing_step",
  outdated_step: "review_outdated_step",
  unclear: "review_unclear_wording",
  wrong_version: "review_version_applicability",
};

const SafeUuidSchema = rejectNullBytes(z.string().uuid());
const SafeProductSlugSchema = rejectNullBytes(SupportProductSlugSchema);
const SafeSha256HexSchema = rejectNullBytes(
  z.string().regex(/^[0-9a-f]{64}$/, "content_sha256 must be 64 lowercase hex characters"),
);
const SafeRevisionSchema = z
  .number()
  .int()
  .min(1, "revision must be >= 1")
  .refine(Number.isSafeInteger, "revision must be a safe integer");

export const KbFeedbackAppliesToVersionsRangeSchema = z
  .object({
    min_release_version: rejectNullBytes(SupportSemverSchema).nullable().optional(),
    max_release_version: rejectNullBytes(SupportSemverSchema).nullable().optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.min_release_version && val.max_release_version) {
      if (compareSemver(val.min_release_version, val.max_release_version) > 0) {
        ctx.addIssue({
          code: "custom",
          path: ["min_release_version"],
          message: "min_release_version must not be greater than max_release_version",
        });
      }
    }
  });

export const KbFeedbackAppliesToVersionsSchema = z.union([
  KbFeedbackAppliesToVersionsRangeSchema,
  z
    .array(rejectNullBytes(SupportSemverSchema))
    .max(
      KB_FEEDBACK_VERSION_LIST_MAX_ITEMS,
      `applies_to_versions: at most ${KB_FEEDBACK_VERSION_LIST_MAX_ITEMS} versions`,
    ),
]);

export type KbFeedbackAppliesToVersions = z.infer<typeof KbFeedbackAppliesToVersionsSchema>;

export const KbFeedbackDocumentInputSchema = z
  .object({
    id: SafeUuidSchema,
    product: SafeProductSlugSchema,
    revision: SafeRevisionSchema,
    content_sha256: SafeSha256HexSchema,
    content: rejectNullBytes(
      z
        .string()
        .max(
          KB_FEEDBACK_CONTENT_MAX_CHARS,
          `content: at most ${KB_FEEDBACK_CONTENT_MAX_CHARS} characters`,
        )
        .refine((v) => v.trim().length > 0, "content is required"),
    ),
    applies_to_versions: KbFeedbackAppliesToVersionsSchema.optional(),
  })
  .strict();

export type KbFeedbackDocumentInput = z.input<typeof KbFeedbackDocumentInputSchema>;

export const KbFeedbackTicketInputSchema = z
  .object({
    ticket_id: SafeUuidSchema,
    product: SafeProductSlugSchema,
    kind: KbFeedbackKindSchema,
    excerpt: rejectNullBytes(
      z
        .string()
        .max(
          KB_FEEDBACK_EXCERPT_MAX_CHARS,
          `excerpt: at most ${KB_FEEDBACK_EXCERPT_MAX_CHARS} characters`,
        )
        .transform((v) => v.trim())
        .pipe(z.string().min(1, "excerpt is required")),
    ),
    release_version: rejectNullBytes(
      z
        .string()
        .max(
          KB_FEEDBACK_RELEASE_VERSION_MAX_CHARS,
          `release_version: at most ${KB_FEEDBACK_RELEASE_VERSION_MAX_CHARS} characters`,
        )
        .transform((v) => v.trim())
        .pipe(z.string().min(1, "release_version must not be empty")),
    )
      .nullable()
      .optional(),
  })
  .strict();

export type KbFeedbackTicketInput = z.input<typeof KbFeedbackTicketInputSchema>;

export const KbFeedbackActorInputSchema = z
  .object({
    github_user_id: z
      .number()
      .int()
      .positive("github_user_id must be a positive integer")
      .refine(Number.isSafeInteger, "github_user_id must be a safe integer"),
  })
  .strict();

export type KbFeedbackActorInput = z.input<typeof KbFeedbackActorInputSchema>;

export const ProposeKbEditInputSchema = z
  .object({
    kb_document: KbFeedbackDocumentInputSchema,
    feedback: KbFeedbackTicketInputSchema,
    proposed_by: KbFeedbackActorInputSchema,
  })
  .strict();

export type ProposeKbEditInput = z.input<typeof ProposeKbEditInputSchema>;
export type ParsedProposeKbEditInput = z.infer<typeof ProposeKbEditInputSchema>;

export const KbFeedbackChecksSchema = z
  .object({
    product_matches: z.boolean(),
    version_applicable: z.boolean(),
    excerpt_contains_command: z.boolean(),
    excerpt_contains_secret_like: z.boolean(),
    stale_base: z.boolean(),
  })
  .strict();

export type KbFeedbackChecks = z.infer<typeof KbFeedbackChecksSchema>;

export const KbEditProposalSchema = z
  .object({
    document_id: SafeUuidSchema,
    product: SafeProductSlugSchema,
    ticket_id: SafeUuidSchema,
    proposed_by_github_user_id: z.number().int().positive(),
    base_revision: SafeRevisionSchema,
    base_content_sha256: SafeSha256HexSchema,
    change_kind: KbFeedbackKindSchema,
    reviewer_notes: z.array(KbFeedbackReviewerNoteCodeSchema).min(1),
    untrusted_feedback_excerpt: z.string().min(1),
    checks: KbFeedbackChecksSchema,
  })
  .strict();

export type KbEditProposal = z.infer<typeof KbEditProposalSchema>;

export const ProposeKbEditSuccessSchema = z
  .object({
    ok: z.literal(true),
    proposal: KbEditProposalSchema,
    warnings: z.array(KbFeedbackWarningCodeSchema),
    requiresHuman: z.literal(true),
  })
  .strict();

export const ProposeKbEditFailureSchema = z
  .object({
    ok: z.literal(false),
    reason: KbFeedbackRejectReasonSchema,
    requiresHuman: z.literal(true),
  })
  .strict();

export const ProposeKbEditOutputSchema = z.discriminatedUnion("ok", [
  ProposeKbEditSuccessSchema,
  ProposeKbEditFailureSchema,
]);

export type ProposeKbEditOutput = z.infer<typeof ProposeKbEditOutputSchema>;

export const KbProposalBaseRefSchema = z
  .object({
    document_id: SafeUuidSchema.optional(),
    base_revision: SafeRevisionSchema,
    base_content_sha256: SafeSha256HexSchema,
  })
  .strict();

export type KbProposalBaseRef = z.infer<typeof KbProposalBaseRefSchema>;

export const KbCurrentDocRefSchema = z
  .object({
    id: SafeUuidSchema.optional(),
    revision: SafeRevisionSchema,
    content_sha256: SafeSha256HexSchema,
  })
  .strict();

export type KbCurrentDocRef = z.infer<typeof KbCurrentDocRefSchema>;

const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i,
  /\b[a-z][a-z0-9+.-]*:\/\/[^:/\s@]+:[^@\s/]+@/i,
  /\b(?:Bearer|token)\s+[A-Za-z0-9._~+/-]{8,}=*/i,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
  /\b(?:gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{16,})\b/,
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\b(?:password|passwd|pwd|secret|client_secret|api[_-]?key|access[_-]?token|refresh[_-]?token|private[_-]?key)\s*[:=]\s*["']?[^\s"',;&]{4,}/i,
  /(?<!sha256:)\b[0-9a-fA-F]{32,}\b/,
];

function isLongBase64OrKeyToken(token: string): boolean {
  const cleaned = token.replace(/^[`"'([{<]+|[`"')\]}>.,;:!?]+$/g, "");
  if (cleaned.length < 24) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(cleaned)) return false;
  if (/^[.~]?\/[A-Za-z0-9._/-]+$/.test(cleaned)) return false;
  if (/^[A-Za-z]:\\/.test(cleaned)) return false;

  const hasUpper = /[A-Z]/.test(cleaned);
  const hasLower = /[a-z]/.test(cleaned);
  const hasDigit = /\d/.test(cleaned);

  if (/^[A-Za-z0-9+/]{22,}={1,2}$/.test(cleaned)) {
    return (hasUpper && hasLower) || hasDigit;
  }

  if (cleaned.length >= 32 && /^[A-Za-z0-9+/=_-]{32,}$/.test(cleaned)) {
    if (hasUpper && hasLower && hasDigit) return true;
    if (/[+/]/.test(cleaned) && (hasUpper || hasDigit)) return true;
  }

  return false;
}

/**
 * Heuristic check for token/key/hex/base64 secrets in untrusted ticket text.
 * Never returns or logs the matched secret.
 */
export function containsSecretLikeContent(text: string): boolean {
  for (const pattern of SECRET_PATTERNS) {
    if (pattern.test(text)) {
      return true;
    }
  }
  const tokens = text.split(/\s+/);
  for (const token of tokens) {
    if (isLongBase64OrKeyToken(token)) {
      return true;
    }
  }
  return false;
}

const URL_RE = /\b(?:https?|ftp|ssh|postgres(?:ql)?|mysql|redis|wss?):\/\/[^\s]+/i;
const UNIX_PATH_RE =
  /(?:^|[\s(`"'[])(?:~\/|\.\.?\/[A-Za-z0-9._-]+|\/(?:etc|var|usr|opt|home|root|tmp|app|srv|bin|sbin|dev|proc|run|mnt|lib)\b|\/[A-Za-z0-9._-]+\/[A-Za-z0-9._/-]+)/;
const WINDOWS_PATH_RE = /(?:\b[A-Za-z]:\\[^\s"'`]+|\\\\[A-Za-z0-9._-]+\\[A-Za-z0-9._\\-]+)/;
const SHELL_OPERATOR_RE = /(?:\$\([^)]+\)|\s(?:\|\||&&|\|)\s)/;
const SHELL_CLI_RE =
  /(?:^|[\s(`;|&])(?:sudo|curl|wget|rm|chmod|chown|bash|sh|zsh|pwsh|powershell|python3?|node|npm|pnpm|yarn|npx|git|docker|kubectl|psql|ssh|scp|cat|grep|sed|awk|export|kill|systemctl|apt-get|apt|brew|pip3?)\s+(?:[-./~]|[A-Za-z0-9_@])/im;

/**
 * Detects shell commands, URLs, or file paths inside untrusted ticket excerpts
 * so reviewers verify them independently rather than copying into KB.
 */
export function detectCommandOrUrlOrPath(text: string): boolean {
  return (
    URL_RE.test(text) ||
    UNIX_PATH_RE.test(text) ||
    WINDOWS_PATH_RE.test(text) ||
    SHELL_OPERATOR_RE.test(text) ||
    SHELL_CLI_RE.test(text)
  );
}

function stripControlAndBidiChars(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (
      code === 0x061c ||
      code === 0x200e ||
      code === 0x200f ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069) ||
      code === 0xfeff
    ) {
      continue;
    }
    if ((code <= 0x1f && code !== 0x09 && code !== 0x0a) || (code >= 0x7f && code <= 0x9f)) {
      continue;
    }
    out += input[i]!;
  }
  return out;
}

/**
 * Neutralizes untrusted ticket feedback text before placing it inside the fenced proposal excerpt:
 * - normalizes CRLF/CR to LF;
 * - strips Unicode Bidi / RTL override characters (including U+202E) and control chars (except \n and \t);
 * - escapes `<` and `>` to neutralize HTML comments (`<!--`) and tags;
 * - neutralizes `@mention` with a zero-width space;
 * - neutralizes Markdown fences (``` and ~~~) with zero-width spaces;
 * - neutralizes slash commands (`/approve-...`, `/deploy`, etc.) with a zero-width space;
 * - neutralizes embedded `UNTRUSTED FEEDBACK` markers so the outer fence cannot be broken.
 */
export function neutralizeUntrustedFeedbackExcerpt(raw: string): string {
  return stripControlAndBidiChars(raw.replace(/\r\n?/g, "\n"))
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/@(?!\u200B)/g, `@${ZERO_WIDTH_SPACE}`)
    .replace(/`{3,}/g, (m) => m.split("").join(ZERO_WIDTH_SPACE))
    .replace(/~{3,}/g, (m) => m.split("").join(ZERO_WIDTH_SPACE))
    .replace(/(^|[\s(["'`])\/(?=[A-Za-z])/gm, `$1/${ZERO_WIDTH_SPACE}`)
    .replace(/\/(?=approve)/gi, `/${ZERO_WIDTH_SPACE}`)
    .replace(/UNTRUSTED\s+FEEDBACK/gi, `UNTRUSTED${ZERO_WIDTH_SPACE} FEEDBACK`);
}

function checkVersionApplicability(
  appliesToVersions: KbFeedbackAppliesToVersions | undefined,
  releaseVersion: string | null | undefined,
): boolean {
  if (releaseVersion === null || releaseVersion === undefined) {
    return true;
  }
  if (appliesToVersions === undefined) {
    return true;
  }
  if (Array.isArray(appliesToVersions)) {
    if (parseSemver(releaseVersion) === null) {
      return false;
    }
    return appliesToVersions.some((v) => compareSemver(v, releaseVersion) === 0);
  }
  const minVer = appliesToVersions.min_release_version ?? null;
  const maxVer = appliesToVersions.max_release_version ?? null;
  if (minVer === null && maxVer === null) {
    return true;
  }
  return isDocApplicable(
    { min_release_version: minVer, max_release_version: maxVer },
    { release_version: releaseVersion, verified: true },
  );
}

/**
 * Pure proposal builder from CSKH feedback against a KB document revision.
 * Never edits KB content directly and never generates KB prose from untrusted ticket text.
 */
export function proposeKbEdit(input: ProposeKbEditInput): ProposeKbEditOutput {
  const parsed = ProposeKbEditInputSchema.parse(input);

  if (parsed.feedback.product !== parsed.kb_document.product) {
    return ProposeKbEditOutputSchema.parse({
      ok: false,
      reason: "product_mismatch",
      requiresHuman: true,
    });
  }

  if (
    containsSecretLikeContent(parsed.feedback.excerpt) ||
    (parsed.feedback.release_version !== null &&
      parsed.feedback.release_version !== undefined &&
      containsSecretLikeContent(parsed.feedback.release_version))
  ) {
    return ProposeKbEditOutputSchema.parse({
      ok: false,
      reason: "secret_like_content",
      requiresHuman: true,
    });
  }

  const versionApplicable = checkVersionApplicability(
    parsed.kb_document.applies_to_versions,
    parsed.feedback.release_version,
  );
  const containsCommand = detectCommandOrUrlOrPath(parsed.feedback.excerpt);

  const warnings: KbFeedbackWarningCode[] = [];
  if (!versionApplicable) {
    warnings.push("version_not_covered");
  }
  if (containsCommand) {
    warnings.push("contains_command_or_url");
  }

  const reviewerNotes: KbFeedbackReviewerNoteCode[] = [
    KIND_TO_REVIEWER_NOTE[parsed.feedback.kind],
    "verify_against_product_code_or_release",
    "author_new_revision_via_p8_03a_workflow",
  ];
  if (!versionApplicable || parsed.feedback.kind === "wrong_version") {
    reviewerNotes.push("check_target_release_version_bounds");
  }
  if (containsCommand) {
    reviewerNotes.push("verify_commands_and_urls_independently");
  }
  if (parsed.feedback.release_version === null || parsed.feedback.release_version === undefined) {
    reviewerNotes.push("confirm_affected_release_version");
  }

  const neutralizedExcerpt = neutralizeUntrustedFeedbackExcerpt(parsed.feedback.excerpt);
  const fencedExcerpt = `[BEGIN ${UNTRUSTED_FEEDBACK_BANNER}]\n${neutralizedExcerpt}\n[END ${UNTRUSTED_FEEDBACK_BANNER}]`;

  return ProposeKbEditOutputSchema.parse({
    ok: true,
    proposal: {
      document_id: parsed.kb_document.id,
      product: parsed.kb_document.product,
      ticket_id: parsed.feedback.ticket_id,
      proposed_by_github_user_id: parsed.proposed_by.github_user_id,
      base_revision: parsed.kb_document.revision,
      base_content_sha256: parsed.kb_document.content_sha256,
      change_kind: parsed.feedback.kind,
      reviewer_notes: reviewerNotes,
      untrusted_feedback_excerpt: fencedExcerpt,
      checks: {
        product_matches: true,
        version_applicable: versionApplicable,
        excerpt_contains_command: containsCommand,
        excerpt_contains_secret_like: false,
        stale_base: false,
      },
    },
    warnings,
    requiresHuman: true,
  });
}

/**
 * Returns true if the current KB document differs from the proposal's base revision or content digest
 * (or references a different document ID when both are present).
 */
export function isProposalStale(
  proposal: KbEditProposal | KbProposalBaseRef,
  currentDoc: KbCurrentDocRef,
): boolean {
  const parsedProposal = z
    .union([KbEditProposalSchema, KbProposalBaseRefSchema])
    .parse(proposal);
  const parsedDoc = KbCurrentDocRefSchema.parse(currentDoc);

  if (
    parsedProposal.document_id !== undefined &&
    parsedDoc.id !== undefined &&
    parsedProposal.document_id !== parsedDoc.id
  ) {
    return true;
  }

  return (
    parsedDoc.revision !== parsedProposal.base_revision ||
    parsedDoc.content_sha256 !== parsedProposal.base_content_sha256
  );
}

// ---------------------------------------------------------------------------
// P9-06B: Persisted Support KB Edit Proposal API contracts
// ---------------------------------------------------------------------------

export const KB_PROPOSAL_STATUSES = ["pending", "approved", "rejected"] as const;
export type KbProposalStatus = (typeof KB_PROPOSAL_STATUSES)[number];
export const KbProposalStatusSchema = z.enum(KB_PROPOSAL_STATUSES);

export const SupportKbProposalCreateSchema = z
  .object({
    ticket_id: SafeUuidSchema,
    document_id: SafeUuidSchema,
    kind: KbFeedbackKindSchema,
    excerpt: rejectNullBytes(
      z
        .string()
        .max(
          KB_FEEDBACK_EXCERPT_MAX_CHARS,
          `excerpt: at most ${KB_FEEDBACK_EXCERPT_MAX_CHARS} characters`,
        )
        .transform((v) => v.trim())
        .pipe(z.string().min(1, "excerpt is required")),
    ).optional(),
  })
  .strict();

export type SupportKbProposalCreate = z.input<typeof SupportKbProposalCreateSchema>;

export const SupportKbProposalListQuerySchema = z
  .object({
    status: KbProposalStatusSchema.optional(),
    ticket_id: SafeUuidSchema.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).default(0),
  })
  .strict();

export type SupportKbProposalListQuery = z.infer<typeof SupportKbProposalListQuerySchema>;

export const SupportKbProposalRecordSchema = z
  .object({
    id: SafeUuidSchema,
    product_id: SafeUuidSchema,
    product: SafeProductSlugSchema,
    ticket_id: SafeUuidSchema,
    document_id: SafeUuidSchema,
    base_revision: SafeRevisionSchema,
    base_content_sha256: SafeSha256HexSchema,
    change_kind: KbFeedbackKindSchema,
    reviewer_notes: z.array(KbFeedbackReviewerNoteCodeSchema).min(1),
    checks: KbFeedbackChecksSchema,
    warnings: z.array(KbFeedbackWarningCodeSchema),
    untrusted_feedback_excerpt: z.string().min(1),
    status: KbProposalStatusSchema,
    created_by_github_user_id: z.number().int().positive(),
    reviewed_by_github_user_id: z.number().int().positive().nullable(),
    reviewed_at: z.string().nullable(),
    created_at: z.string(),
    stale: z.boolean(),
  })
  .strict();

export type SupportKbProposalRecord = z.infer<typeof SupportKbProposalRecordSchema>;

export const SupportKbProposalListResponseSchema = z
  .object({
    items: z.array(SupportKbProposalRecordSchema),
    limit: z.number().int(),
    offset: z.number().int(),
  })
  .strict();

export type SupportKbProposalListResponse = z.infer<typeof SupportKbProposalListResponseSchema>;
