import { z } from "zod";
import { rejectNullBytes } from "./common";
import { KB_QUERY_MAX_CHARS, SupportKbDocKeySchema } from "./support-kb";

/**
 * Support ticket KB answer suggestion contracts (P8-03B).
 * Pure schemas and constants safe for both browser and server bundles (no node:* imports).
 */

export const SUPPORT_ANSWER_MODEL = "claude-haiku-5-5" as const;
export const SUPPORT_ANSWER_QUERY_MAX_CHARS = KB_QUERY_MAX_CHARS;
export const SUPPORT_ANSWER_MAX_SNIPPETS = 5;
export const SUPPORT_ANSWER_MAX_EXCERPT_CHARS = 6000;
export const SUPPORT_ANSWER_LOCALES = ["vi", "en"] as const;
export type SupportAnswerLocale = (typeof SUPPORT_ANSWER_LOCALES)[number];

export const SupportAnswerDisclaimerText =
  "Gợi ý do AI soạn, cần người kiểm tra trước khi gửi. Hệ thống không tự gửi." as const;

export const SupportAnswerSuggestRequestSchema = z
  .object({
    query: rejectNullBytes(
      z
        .string()
        .transform((v) => v.trim())
        .pipe(
          z
            .string()
            .min(1, "query is required")
            .max(
              SUPPORT_ANSWER_QUERY_MAX_CHARS,
              `query: at most ${SUPPORT_ANSWER_QUERY_MAX_CHARS} characters`,
            ),
        ),
    ),
    locale: z.enum(SUPPORT_ANSWER_LOCALES),
  })
  .strict();

export type SupportAnswerSuggestRequest = z.infer<typeof SupportAnswerSuggestRequestSchema>;

/** Structured output expected from Claude (citations hold doc_key values from the sent KB excerpts). */
export const SupportAnswerModelOutputSchema = z
  .object({
    answer: rejectNullBytes(z.string().max(8000)),
    citations: z
      .array(rejectNullBytes(z.string().min(1).max(160)))
      .max(SUPPORT_ANSWER_MAX_SNIPPETS),
    insufficient: z.boolean(),
  })
  .strict();

export type SupportAnswerModelOutput = z.infer<typeof SupportAnswerModelOutputSchema>;

export const SupportAnswerCitationSchema = z
  .object({
    doc_key: SupportKbDocKeySchema,
    revision: z.number().int().min(1),
    title: z.string().min(1),
    content_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();

export type SupportAnswerCitation = z.infer<typeof SupportAnswerCitationSchema>;

export const SupportAnswerNoSourceResponseSchema = z
  .object({
    status: z.literal("no_source"),
  })
  .strict();

export const SupportAnswerSuggestedResponseSchema = z
  .object({
    status: z.literal("suggested"),
    answer: z.string().min(1),
    citations: z.array(SupportAnswerCitationSchema).min(1),
    requiresHuman: z.literal(true),
  })
  .strict();

export const SupportAnswerSuggestResponseSchema = z.discriminatedUnion("status", [
  SupportAnswerNoSourceResponseSchema,
  SupportAnswerSuggestedResponseSchema,
]);

export type SupportAnswerSuggestResponse = z.infer<typeof SupportAnswerSuggestResponseSchema>;
