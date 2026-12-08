import { z } from "zod";
import { rejectNullBytes } from "./common";
import {
  SUPPORT_TICKET_DESCRIPTION_MAX_CHARS,
  SUPPORT_TICKET_TITLE_MAX_CHARS,
  SupportTicketStatusSchema,
} from "./support-ticket";
import { SupportTriageCategorySchema } from "./support-triage";

/**
 * Pure rule-based Support Ticket duplicate detection and clustering (P8-07A).
 * - Advisory only (PACE policy §6): never auto-merges or auto-closes tickets; `requiresHuman` is always `true`.
 * - Pure functions, no LLM/network/node:* imports (safe for both browser and server bundles).
 */

export const SUPPORT_DUPLICATE_MAX_TICKETS = 500;
export const SUPPORT_DUPLICATE_MAX_CANDIDATES = 10;
export const SUPPORT_DUPLICATE_PRODUCT_MAX_CHARS = 128;
export const SUPPORT_DUPLICATE_RELEASE_MAX_CHARS = 128;
export const SUPPORT_DUPLICATE_ID_MAX_CHARS = 128;

/** Proposed default threshold; requires Owner approval (`REQUIRES_OWNER_APPROVAL`). */
export const DEFAULT_SUPPORT_DUPLICATE_MIN_SCORE = 0.6;

export const SUPPORT_DUPLICATE_TICKET_KINDS = ["bug", "question", "feature", "security"] as const;
export const SupportDuplicateTicketKindSchema = z.enum(SUPPORT_DUPLICATE_TICKET_KINDS);
export type SupportDuplicateTicketKind = z.infer<typeof SupportDuplicateTicketKindSchema>;

export const SupportDuplicateTicketStatusSchema = SupportTicketStatusSchema;
export type SupportDuplicateTicketStatus = z.infer<typeof SupportDuplicateTicketStatusSchema>;

export const SUPPORT_DUPLICATE_MATCH_REASONS = [
  "same_error_code",
  "title_overlap",
  "description_overlap",
  "same_kind",
  "same_release",
] as const;
export const SupportDuplicateMatchReasonSchema = z.enum(SUPPORT_DUPLICATE_MATCH_REASONS);
export type SupportDuplicateMatchReason = z.infer<typeof SupportDuplicateMatchReasonSchema>;

export const SUPPORT_DUPLICATE_GLOBAL_REASONS = ["security_never_grouped"] as const;
export const SupportDuplicateGlobalReasonSchema = z.enum(SUPPORT_DUPLICATE_GLOBAL_REASONS);
export type SupportDuplicateGlobalReason = z.infer<typeof SupportDuplicateGlobalReasonSchema>;

const TicketIdSchema = rejectNullBytes(
  z
    .string()
    .transform((v) => v.trim())
    .pipe(
      z
        .string()
        .min(1, "id is required")
        .max(SUPPORT_DUPLICATE_ID_MAX_CHARS, `id: at most ${SUPPORT_DUPLICATE_ID_MAX_CHARS} characters`),
    ),
);

const TicketProductSchema = rejectNullBytes(
  z
    .string()
    .transform((v) => v.trim())
    .pipe(
      z
        .string()
        .min(1, "product is required")
        .max(
          SUPPORT_DUPLICATE_PRODUCT_MAX_CHARS,
          `product: at most ${SUPPORT_DUPLICATE_PRODUCT_MAX_CHARS} characters`,
        ),
    ),
);

const TicketTitleSchema = rejectNullBytes(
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

const TicketDescriptionSchema = rejectNullBytes(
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

const TicketReleaseVersionSchema = rejectNullBytes(
  z
    .string()
    .transform((v) => v.trim())
    .pipe(
      z
        .string()
        .min(1, "release_version must not be empty")
        .max(
          SUPPORT_DUPLICATE_RELEASE_MAX_CHARS,
          `release_version: at most ${SUPPORT_DUPLICATE_RELEASE_MAX_CHARS} characters`,
        ),
    ),
)
  .nullable()
  .optional();

const TicketCreatedAtSchema = rejectNullBytes(
  z
    .string()
    .transform((v) => v.trim())
    .pipe(z.string().min(1, "created_at is required").max(64))
    .refine((v) => Number.isFinite(Date.parse(v)), "created_at must be a valid ISO timestamp"),
);

export const SupportDuplicateTargetTicketSchema = z
  .object({
    id: TicketIdSchema.optional(),
    product: TicketProductSchema,
    title: TicketTitleSchema,
    description: TicketDescriptionSchema,
    kind: SupportDuplicateTicketKindSchema,
    triage_category: SupportTriageCategorySchema.optional(),
    release_version: TicketReleaseVersionSchema,
    status: SupportDuplicateTicketStatusSchema.optional(),
    created_at: TicketCreatedAtSchema.optional(),
  })
  .strict();

export type SupportDuplicateTargetTicket = z.input<typeof SupportDuplicateTargetTicketSchema>;

export const SupportDuplicateCandidateTicketSchema = z
  .object({
    id: TicketIdSchema,
    product: TicketProductSchema,
    title: TicketTitleSchema,
    description: TicketDescriptionSchema,
    kind: SupportDuplicateTicketKindSchema,
    triage_category: SupportTriageCategorySchema.optional(),
    release_version: TicketReleaseVersionSchema,
    status: SupportDuplicateTicketStatusSchema,
    created_at: TicketCreatedAtSchema,
  })
  .strict();

export type SupportDuplicateCandidateTicket = z.input<typeof SupportDuplicateCandidateTicketSchema>;
export type ParsedSupportDuplicateTicket = z.infer<typeof SupportDuplicateCandidateTicketSchema>;

export const FindDuplicateCandidatesInputSchema = z
  .object({
    ticket: SupportDuplicateTargetTicketSchema,
    candidates: z
      .array(SupportDuplicateCandidateTicketSchema)
      .max(
        SUPPORT_DUPLICATE_MAX_TICKETS,
        `candidates: at most ${SUPPORT_DUPLICATE_MAX_TICKETS} items`,
      ),
    min_score: z.number().min(0).max(1).default(DEFAULT_SUPPORT_DUPLICATE_MIN_SCORE),
    limit: z
      .number()
      .int()
      .min(1)
      .max(SUPPORT_DUPLICATE_MAX_CANDIDATES)
      .default(SUPPORT_DUPLICATE_MAX_CANDIDATES),
  })
  .strict();

export type FindDuplicateCandidatesInput = z.input<typeof FindDuplicateCandidatesInputSchema>;

export const SupportDuplicateCandidateMatchSchema = z
  .object({
    id: z.string().min(1),
    score: z.number().min(0).max(1),
    reasons: z.array(SupportDuplicateMatchReasonSchema),
    matchedErrorCodes: z.array(z.string().min(1)),
    status: SupportDuplicateTicketStatusSchema,
    created_at: z.string().min(1),
    requiresHuman: z.literal(true),
  })
  .strict();

export type SupportDuplicateCandidateMatch = z.infer<typeof SupportDuplicateCandidateMatchSchema>;

export const FindDuplicateCandidatesOutputSchema = z
  .object({
    candidates: z
      .array(SupportDuplicateCandidateMatchSchema)
      .max(SUPPORT_DUPLICATE_MAX_CANDIDATES),
    reasons: z.array(SupportDuplicateGlobalReasonSchema),
    stats: z
      .object({
        total_received: z.number().int().nonnegative(),
        evaluated: z.number().int().nonnegative(),
        matched: z.number().int().nonnegative(),
        skipped_other_product: z.number().int().nonnegative(),
        skipped_security: z.number().int().nonnegative(),
        skipped_self: z.number().int().nonnegative(),
        below_threshold: z.number().int().nonnegative(),
      })
      .strict(),
    requiresHuman: z.literal(true),
  })
  .strict();

export type FindDuplicateCandidatesOutput = z.infer<typeof FindDuplicateCandidatesOutputSchema>;

export const SupportDuplicateClusterTicketsSchema = z
  .array(SupportDuplicateCandidateTicketSchema)
  .max(
    SUPPORT_DUPLICATE_MAX_TICKETS,
    `tickets: at most ${SUPPORT_DUPLICATE_MAX_TICKETS} items`,
  )
  .superRefine((tickets, ctx) => {
    const seen = new Set<string>();
    for (let i = 0; i < tickets.length; i++) {
      const id = tickets[i]!.id;
      if (seen.has(id)) {
        ctx.addIssue({
          code: "custom",
          path: [i, "id"],
          message: `duplicate ticket id "${id}" in input`,
        });
        return;
      }
      seen.add(id);
    }
  });

export type SupportDuplicateClusterTicketsInput = z.input<
  typeof SupportDuplicateClusterTicketsSchema
>;

export const GroupDuplicateClustersOptionsSchema = z
  .object({
    min_score: z.number().min(0).max(1).default(DEFAULT_SUPPORT_DUPLICATE_MIN_SCORE),
  })
  .strict();

export type GroupDuplicateClustersOptions = z.input<typeof GroupDuplicateClustersOptionsSchema>;

export const SupportDuplicateClusterSchema = z
  .object({
    canonicalId: z.string().min(1),
    product: z.string().min(1),
    ticketIds: z.array(z.string().min(1)).min(2),
    minScore: z.number().min(0).max(1),
    maxScore: z.number().min(0).max(1),
    reasons: z.array(SupportDuplicateMatchReasonSchema),
    requiresHuman: z.literal(true),
  })
  .strict();

export type SupportDuplicateCluster = z.infer<typeof SupportDuplicateClusterSchema>;

export const GroupDuplicateClustersOutputSchema = z
  .object({
    clusters: z.array(SupportDuplicateClusterSchema),
    singletonIds: z.array(z.string().min(1)),
    excludedSecurityIds: z.array(z.string().min(1)),
    stats: z
      .object({
        total_tickets: z.number().int().nonnegative(),
        clustered_tickets: z.number().int().nonnegative(),
        cluster_count: z.number().int().nonnegative(),
        singleton_count: z.number().int().nonnegative(),
        skipped_security: z.number().int().nonnegative(),
        cross_product_pairs_skipped: z.number().int().nonnegative(),
      })
      .strict(),
    requiresHuman: z.literal(true),
  })
  .strict();

export type GroupDuplicateClustersOutput = z.infer<typeof GroupDuplicateClustersOutputSchema>;

const STOPWORDS_VI_EN = new Set<string>([
  // Short Vietnamese stopwords (diacritics stripped)
  "a",
  "ai",
  "anh",
  "ban",
  "bi",
  "cac",
  "chi",
  "cho",
  "chung",
  "co",
  "cu",
  "cua",
  "cung",
  "da",
  "dang",
  "de",
  "den",
  "deu",
  "do",
  "duoc",
  "duoi",
  "em",
  "gi",
  "hai",
  "hay",
  "ho",
  "hoac",
  "it",
  "khi",
  "kia",
  "la",
  "lai",
  "luc",
  "ma",
  "minh",
  "mot",
  "nao",
  "nay",
  "nen",
  "neu",
  "ngoai",
  "nha",
  "nhat",
  "nhe",
  "nhieu",
  "nhu",
  "nhung",
  "no",
  "nua",
  "o",
  "qua",
  "rat",
  "roi",
  "sao",
  "sau",
  "se",
  "ta",
  "tai",
  "the",
  "thi",
  "toi",
  "tren",
  "trong",
  "truoc",
  "tu",
  "u",
  "va",
  "van",
  "ve",
  "vi",
  "viec",
  "voi",
  // Short English stopwords
  "am",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "been",
  "being",
  "but",
  "by",
  "can",
  "could",
  "did",
  "do",
  "does",
  "else",
  "for",
  "from",
  "had",
  "has",
  "have",
  "he",
  "hello",
  "here",
  "hi",
  "i",
  "if",
  "in",
  "into",
  "is",
  "it",
  "its",
  "may",
  "me",
  "might",
  "my",
  "of",
  "on",
  "or",
  "our",
  "please",
  "she",
  "should",
  "thank",
  "thanks",
  "that",
  "the",
  "their",
  "them",
  "then",
  "there",
  "these",
  "they",
  "this",
  "those",
  "to",
  "was",
  "we",
  "were",
  "when",
  "while",
  "will",
  "with",
  "would",
  "you",
  "your",
]);

/**
 * Normalize text for lexical duplicate matching:
 * lowercase, strip Vietnamese/Unicode diacritics (including đ -> d), replace special chars with spaces.
 */
export function normalizeDuplicateText(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Tokenize normalized text and drop short Vietnamese/English stopwords.
 */
export function tokenizeDuplicateText(text: string): string[] {
  const normalized = normalizeDuplicateText(text);
  if (normalized.length === 0) return [];
  return normalized.split(" ").filter((token) => token.length > 0 && !STOPWORDS_VI_EN.has(token));
}

/**
 * Extract exact machine error codes (`E\d+`, `HTTP 5xx`, `ERR_[A-Z_]+`) normalized to uppercase.
 */
export function extractErrorCodes(text: string): string[] {
  const found = new Set<string>();
  const eCodeRe = /\bE\d+\b/gi;
  const http5xxRe = /\bHTTP[\s/_-]?(5\d{2}|5xx)\b/gi;
  const errConstRe = /\bERR_[A-Z0-9_]+\b/gi;

  for (const match of text.matchAll(eCodeRe)) {
    found.add(match[0].toUpperCase());
  }
  for (const match of text.matchAll(http5xxRe)) {
    found.add(`HTTP ${match[1]!.toUpperCase()}`);
  }
  for (const match of text.matchAll(errConstRe)) {
    found.add(match[0].toUpperCase());
  }

  return Array.from(found).sort();
}

class StringIdMap {
  private readonly map = new Map<string, number>();

  intern(value: string): number {
    const existing = this.map.get(value);
    if (existing !== undefined) return existing;
    const next = this.map.size;
    this.map.set(value, next);
    return next;
  }

  internSortedUnique(values: readonly string[]): number[] {
    if (values.length === 0) return [];
    const ids = new Set<number>();
    for (const v of values) {
      ids.add(this.intern(v));
    }
    return Array.from(ids).sort((a, b) => a - b);
  }
}

interface TextSignature {
  readonly unigrams: readonly number[];
  readonly bigrams: readonly number[];
}

interface PreparedTicket {
  readonly id: string;
  readonly product: string;
  readonly kind: SupportDuplicateTicketKind;
  readonly releaseVersion: string | null;
  readonly status: SupportDuplicateTicketStatus;
  readonly createdAt: string;
  readonly createdAtMs: number;
  readonly titleSig: TextSignature;
  readonly descSig: TextSignature;
  readonly combinedSig: TextSignature;
  readonly errorCodeIds: readonly number[];
  readonly errorCodes: readonly string[];
}

function buildTextSignature(tokens: readonly string[], indexer: StringIdMap): TextSignature {
  const unigrams = indexer.internSortedUnique(tokens);
  if (tokens.length < 2) {
    return { unigrams, bigrams: [] };
  }
  const bigramStrings: string[] = [];
  for (let i = 0; i < tokens.length - 1; i++) {
    bigramStrings.push(`${tokens[i]!} ${tokens[i + 1]!}`);
  }
  return {
    unigrams,
    bigrams: indexer.internSortedUnique(bigramStrings),
  };
}

function prepareTicket(
  ticket: {
    id: string;
    product: string;
    title: string;
    description: string;
    kind: SupportDuplicateTicketKind;
    release_version?: string | null;
    status: SupportDuplicateTicketStatus;
    created_at: string;
  },
  textIndexer: StringIdMap,
  codeIndexer: StringIdMap,
): PreparedTicket {
  const titleTokens = tokenizeDuplicateText(ticket.title);
  const descTokens = tokenizeDuplicateText(ticket.description);
  const combinedTokens = [...titleTokens, ...descTokens];
  const errorCodes = extractErrorCodes(`${ticket.title} ${ticket.description}`);

  return {
    id: ticket.id,
    product: ticket.product,
    kind: ticket.kind,
    releaseVersion: ticket.release_version ?? null,
    status: ticket.status,
    createdAt: ticket.created_at,
    createdAtMs: Date.parse(ticket.created_at),
    titleSig: buildTextSignature(titleTokens, textIndexer),
    descSig: buildTextSignature(descTokens, textIndexer),
    combinedSig: buildTextSignature(combinedTokens, textIndexer),
    errorCodeIds: codeIndexer.internSortedUnique(errorCodes),
    errorCodes,
  };
}

function jaccardSorted(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  let i = 0;
  let j = 0;
  let intersection = 0;
  while (i < a.length && j < b.length) {
    const va = a[i]!;
    const vb = b[j]!;
    if (va === vb) {
      intersection += 1;
      i += 1;
      j += 1;
    } else if (va < vb) {
      i += 1;
    } else {
      j += 1;
    }
  }
  if (intersection === 0) return 0;
  return intersection / (a.length + b.length - intersection);
}

function signatureSimilarity(a: TextSignature, b: TextSignature): number {
  const unigram = jaccardSorted(a.unigrams, b.unigrams);
  if (unigram === 0) return 0;
  if (a.bigrams.length === 0 || b.bigrams.length === 0) {
    return unigram;
  }
  const bigram = jaccardSorted(a.bigrams, b.bigrams);
  return 0.6 * unigram + 0.4 * bigram;
}

function intersectStrings(a: readonly string[], b: readonly string[]): string[] {
  if (a.length === 0 || b.length === 0) return [];
  const bSet = new Set(b);
  return a.filter((item) => bSet.has(item));
}

function roundScore(value: number): number {
  const clamped = Math.max(0, Math.min(1, value));
  return Math.round(clamped * 10000) / 10000;
}

function isSecurityTicket(ticket: {
  kind: SupportDuplicateTicketKind;
  triage_category?: string | undefined;
}): boolean {
  return ticket.kind === "security" || ticket.triage_category === "security";
}

const REASON_BIT_ERROR_CODE = 1 << 0;
const REASON_BIT_TITLE = 1 << 1;
const REASON_BIT_DESC = 1 << 2;
const REASON_BIT_KIND = 1 << 3;
const REASON_BIT_RELEASE = 1 << 4;

function reasonMaskToArray(mask: number): SupportDuplicateMatchReason[] {
  const reasons: SupportDuplicateMatchReason[] = [];
  if (mask & REASON_BIT_ERROR_CODE) reasons.push("same_error_code");
  if (mask & REASON_BIT_TITLE) reasons.push("title_overlap");
  if (mask & REASON_BIT_DESC) reasons.push("description_overlap");
  if (mask & REASON_BIT_KIND) reasons.push("same_kind");
  if (mask & REASON_BIT_RELEASE) reasons.push("same_release");
  return reasons;
}

interface PairScoreResult {
  readonly score: number;
  readonly reasonMask: number;
  readonly hasErrorOverlap: boolean;
}

function scorePreparedPair(a: PreparedTicket, b: PreparedTicket): PairScoreResult {
  const titleSim = signatureSimilarity(a.titleSig, b.titleSig);
  const descSim = signatureSimilarity(a.descSig, b.descSig);
  const combinedSim = signatureSimilarity(a.combinedSig, b.combinedSig);
  const errorCodeSim = jaccardSorted(a.errorCodeIds, b.errorCodeIds);

  if (titleSim === 0 && descSim === 0 && combinedSim === 0 && errorCodeSim === 0) {
    return { score: 0, reasonMask: 0, hasErrorOverlap: false };
  }

  const sameKind = a.kind === b.kind;
  const sameRelease = a.releaseVersion !== null && a.releaseVersion === b.releaseVersion;
  const textComponent = 0.4 * titleSim + 0.4 * descSim + 0.2 * combinedSim;
  const kindBonus = sameKind ? 0.08 : 0;
  const releaseBonus = sameRelease ? 0.07 : 0;

  const baseScore = 0.85 * textComponent + kindBonus + releaseBonus;
  const errorScore =
    errorCodeSim > 0 ? 0.65 * errorCodeSim + 0.2 * textComponent + kindBonus + releaseBonus : 0;
  const score = roundScore(Math.max(baseScore, errorScore));

  let reasonMask = 0;
  if (errorCodeSim > 0) reasonMask |= REASON_BIT_ERROR_CODE;
  if (titleSim > 0) reasonMask |= REASON_BIT_TITLE;
  if (descSim > 0) reasonMask |= REASON_BIT_DESC;
  if (sameKind) reasonMask |= REASON_BIT_KIND;
  if (sameRelease) reasonMask |= REASON_BIT_RELEASE;

  return { score, reasonMask, hasErrorOverlap: errorCodeSim > 0 };
}

function compareTicketsDeterministically(
  a: { createdAtMs: number; id: string },
  b: { createdAtMs: number; id: string },
): number {
  if (a.createdAtMs !== b.createdAtMs) {
    return a.createdAtMs - b.createdAtMs;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Find up to 10 duplicate candidates within the same product for a new support ticket.
 * Never matches across products and never suggests grouping for security tickets.
 */
export function findDuplicateCandidates(
  input: FindDuplicateCandidatesInput,
): FindDuplicateCandidatesOutput {
  const parsed = FindDuplicateCandidatesInputSchema.parse(input);
  const { ticket, candidates, min_score: minScore, limit } = parsed;

  if (isSecurityTicket(ticket)) {
    return FindDuplicateCandidatesOutputSchema.parse({
      candidates: [],
      reasons: ["security_never_grouped"],
      stats: {
        total_received: candidates.length,
        evaluated: 0,
        matched: 0,
        skipped_other_product: 0,
        skipped_security: 0,
        skipped_self: 0,
        below_threshold: 0,
      },
      requiresHuman: true,
    });
  }

  const textIndexer = new StringIdMap();
  const codeIndexer = new StringIdMap();
  const preparedTarget = prepareTicket(
    {
      id: ticket.id ?? "__target__",
      product: ticket.product,
      title: ticket.title,
      description: ticket.description,
      kind: ticket.kind,
      release_version: ticket.release_version,
      status: ticket.status ?? "open",
      created_at: ticket.created_at ?? "1970-01-01T00:00:00.000Z",
    },
    textIndexer,
    codeIndexer,
  );

  let evaluated = 0;
  let skippedOtherProduct = 0;
  let skippedSecurity = 0;
  let skippedSelf = 0;
  let belowThreshold = 0;
  const matched: SupportDuplicateCandidateMatch[] = [];

  for (const candidate of candidates) {
    if (ticket.id !== undefined && candidate.id === ticket.id) {
      skippedSelf += 1;
      continue;
    }
    if (candidate.product !== ticket.product) {
      skippedOtherProduct += 1;
      continue;
    }
    if (isSecurityTicket(candidate)) {
      skippedSecurity += 1;
      continue;
    }

    evaluated += 1;
    const preparedCandidate = prepareTicket(candidate, textIndexer, codeIndexer);
    const pair = scorePreparedPair(preparedTarget, preparedCandidate);

    if (pair.score < minScore) {
      belowThreshold += 1;
      continue;
    }

    matched.push({
      id: candidate.id,
      score: pair.score,
      reasons: reasonMaskToArray(pair.reasonMask),
      matchedErrorCodes: pair.hasErrorOverlap
        ? intersectStrings(preparedTarget.errorCodes, preparedCandidate.errorCodes)
        : [],
      status: candidate.status,
      created_at: candidate.created_at,
      requiresHuman: true,
    });
  }

  matched.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return compareTicketsDeterministically(
      { createdAtMs: Date.parse(a.created_at), id: a.id },
      { createdAtMs: Date.parse(b.created_at), id: b.id },
    );
  });

  const topMatches = matched.slice(0, Math.min(limit, SUPPORT_DUPLICATE_MAX_CANDIDATES));

  return FindDuplicateCandidatesOutputSchema.parse({
    candidates: topMatches,
    reasons: [],
    stats: {
      total_received: candidates.length,
      evaluated,
      matched: topMatches.length,
      skipped_other_product: skippedOtherProduct,
      skipped_security: skippedSecurity,
      skipped_self: skippedSelf,
      below_threshold: belowThreshold,
    },
    requiresHuman: true,
  });
}

class DeterministicUnionFind {
  private readonly parent: number[];

  constructor(size: number) {
    this.parent = Array.from({ length: size }, (_, i) => i);
  }

  find(x: number): number {
    let root = x;
    while (this.parent[root]! !== root) {
      root = this.parent[root]!;
    }
    let curr = x;
    while (curr !== root) {
      const next = this.parent[curr]!;
      this.parent[curr] = root;
      curr = next;
    }
    return root;
  }

  /** Always keeps the smaller index as root so canonicalId is the oldest ticket. */
  union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return;
    if (ra < rb) {
      this.parent[rb] = ra;
    } else {
      this.parent[ra] = rb;
    }
  }
}

/**
 * Group up to 500 tickets into deterministic duplicate clusters via union-find.
 * Never compares tickets across products and excludes security tickets from clustering.
 */
export function groupDuplicateClusters(
  tickets: SupportDuplicateClusterTicketsInput,
  options?: GroupDuplicateClustersOptions,
): GroupDuplicateClustersOutput {
  const parsedTickets = SupportDuplicateClusterTicketsSchema.parse(tickets);
  const parsedOptions = GroupDuplicateClustersOptionsSchema.parse(options ?? {});
  const minScore = parsedOptions.min_score;

  const textIndexer = new StringIdMap();
  const codeIndexer = new StringIdMap();

  const excludedSecurity: PreparedTicket[] = [];
  const activeTickets: PreparedTicket[] = [];

  for (const ticket of parsedTickets) {
    const prepared = prepareTicket(ticket, textIndexer, codeIndexer);
    if (isSecurityTicket(ticket)) {
      excludedSecurity.push(prepared);
    } else {
      activeTickets.push(prepared);
    }
  }

  excludedSecurity.sort(compareTicketsDeterministically);
  activeTickets.sort(compareTicketsDeterministically);

  const n = activeTickets.length;
  const uf = new DeterministicUnionFind(n);
  const pairRecords: Array<{
    i: number;
    j: number;
    score: number;
    reasonMask: number;
  }> = [];
  let crossProductPairsSkipped = 0;

  for (let i = 0; i < n; i++) {
    const a = activeTickets[i]!;
    for (let j = i + 1; j < n; j++) {
      const b = activeTickets[j]!;
      if (a.product !== b.product) {
        crossProductPairsSkipped += 1;
        continue;
      }
      const pair = scorePreparedPair(a, b);
      if (pair.score >= minScore) {
        uf.union(i, j);
        pairRecords.push({ i, j, score: pair.score, reasonMask: pair.reasonMask });
      }
    }
  }

  const componentIndices = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const root = uf.find(i);
    const list = componentIndices.get(root);
    if (list) {
      list.push(i);
    } else {
      componentIndices.set(root, [i]);
    }
  }

  const clusterMeta = new Map<
    number,
    { minScore: number; maxScore: number; reasonMask: number }
  >();
  for (const record of pairRecords) {
    const root = uf.find(record.i);
    let meta = clusterMeta.get(root);
    if (!meta) {
      meta = {
        minScore: record.score,
        maxScore: record.score,
        reasonMask: record.reasonMask,
      };
      clusterMeta.set(root, meta);
    } else {
      if (record.score < meta.minScore) meta.minScore = record.score;
      if (record.score > meta.maxScore) meta.maxScore = record.score;
      meta.reasonMask |= record.reasonMask;
    }
  }

  const clusters: SupportDuplicateCluster[] = [];
  const singletonIds: string[] = [];

  for (const [root, indices] of componentIndices.entries()) {
    if (indices.length < 2) {
      singletonIds.push(activeTickets[indices[0]!]!.id);
      continue;
    }
    const meta = clusterMeta.get(root)!;
    const canonical = activeTickets[indices[0]!]!;

    clusters.push({
      canonicalId: canonical.id,
      product: canonical.product,
      ticketIds: indices.map((idx) => activeTickets[idx]!.id),
      minScore: meta.minScore,
      maxScore: meta.maxScore,
      reasons: reasonMaskToArray(meta.reasonMask),
      requiresHuman: true,
    });
  }

  let clusteredTickets = 0;
  for (const cluster of clusters) {
    clusteredTickets += cluster.ticketIds.length;
  }

  return GroupDuplicateClustersOutputSchema.parse({
    clusters,
    singletonIds,
    excludedSecurityIds: excludedSecurity.map((t) => t.id),
    stats: {
      total_tickets: parsedTickets.length,
      clustered_tickets: clusteredTickets,
      cluster_count: clusters.length,
      singleton_count: singletonIds.length,
      skipped_security: excludedSecurity.length,
      cross_product_pairs_skipped: crossProductPairsSkipped,
    },
    requiresHuman: true,
  });
}
