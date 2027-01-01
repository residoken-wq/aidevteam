import { z } from "zod";
import { rejectNullBytes } from "./common";
import { SupportEnvironmentSchema, SupportTenantHashSchema } from "./support-registry";
import { SupportTicketHotfixSummarySchema } from "./support-ticket-hotfix";
import {
  SUPPORT_TICKET_DESCRIPTION_MAX_CHARS,
  SUPPORT_TICKET_TITLE_MAX_CHARS,
  SupportTicketKindSchema,
  SupportTicketStatusSchema,
  type SupportTicketKind,
  type SupportTicketStatus,
} from "./support-ticket-primitives";
import { SupportTicketSlaSchema } from "./support-ticket-sla";

export {
  SUPPORT_TICKET_DESCRIPTION_MAX_CHARS,
  SUPPORT_TICKET_TITLE_MAX_CHARS,
  SupportTicketKindSchema,
  SupportTicketStatusSchema,
  type SupportTicketKind,
  type SupportTicketStatus,
};

/**
 * Support ticket intake, consent, and PII-redacted evidence contracts (P8-04A).
 * Pure Zod schemas only (safe for both browser and server bundles).
 */

export const SUPPORT_TICKET_EVIDENCE_MAX_DEPTH = 5;
export const SUPPORT_TICKET_EVIDENCE_MAX_KEYS = 200;
export const SUPPORT_TICKET_EVIDENCE_MAX_BYTES = 64 * 1024;

const Utf8Encoder = (
  globalThis as unknown as { TextEncoder: new () => { encode(input: string): Uint8Array } }
).TextEncoder;

function utf8ByteLength(value: string): number {
  return new Utf8Encoder().encode(value).length;
}

interface EvidenceInspectResult {
  readonly ok: boolean;
  readonly reason?: string;
}

function inspectEvidenceValue(
  value: unknown,
  depth: number,
  state: { keys: number },
): EvidenceInspectResult {
  if (typeof value === "string") {
    return value.includes("\u0000")
      ? { ok: false, reason: "evidence must not contain null bytes" }
      : { ok: true };
  }
  if (value === null || typeof value === "boolean") {
    return { ok: true };
  }
  if (typeof value === "number") {
    return Number.isFinite(value)
      ? { ok: true }
      : { ok: false, reason: "evidence numbers must be finite JSON numbers" };
  }
  if (typeof value !== "object") {
    return { ok: false, reason: "evidence must contain valid JSON values only" };
  }

  if (depth > SUPPORT_TICKET_EVIDENCE_MAX_DEPTH) {
    return {
      ok: false,
      reason: `evidence exceeds maximum nesting depth of ${SUPPORT_TICKET_EVIDENCE_MAX_DEPTH}`,
    };
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      const child = inspectEvidenceValue(item, depth + 1, state);
      if (!child.ok) return child;
    }
    return { ok: true };
  }

  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return { ok: false, reason: "evidence must contain plain JSON objects" };
  }

  const entries = Object.entries(value as Record<string, unknown>);
  state.keys += entries.length;
  if (state.keys > SUPPORT_TICKET_EVIDENCE_MAX_KEYS) {
    return {
      ok: false,
      reason: `evidence exceeds maximum of ${SUPPORT_TICKET_EVIDENCE_MAX_KEYS} keys`,
    };
  }

  for (const [k, v] of entries) {
    if (k.includes("\u0000")) {
      return { ok: false, reason: "evidence keys must not contain null bytes" };
    }
    const child = inspectEvidenceValue(v, depth + 1, state);
    if (!child.ok) return child;
  }
  return { ok: true };
}

export const SupportTicketEvidenceSchema = z
  .record(rejectNullBytes(z.string()), z.unknown())
  .superRefine((value, ctx) => {
    const state = { keys: 0 };
    const inspected = inspectEvidenceValue(value, 1, state);
    if (!inspected.ok) {
      ctx.addIssue({
        code: "custom",
        message: inspected.reason ?? "invalid evidence structure",
      });
      return;
    }
    const serialized = JSON.stringify(value);
    if (utf8ByteLength(serialized) > SUPPORT_TICKET_EVIDENCE_MAX_BYTES) {
      ctx.addIssue({
        code: "custom",
        message: `evidence: at most ${SUPPORT_TICKET_EVIDENCE_MAX_BYTES} bytes`,
      });
    }
  });

export const SupportTicketCreateSchema = z
  .object({
    kind: SupportTicketKindSchema,
    title: rejectNullBytes(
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
    ),
    description: rejectNullBytes(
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
    ),
    evidence: SupportTicketEvidenceSchema.optional(),
    evidence_consent: z.boolean().optional(),
    release_version: rejectNullBytes(z.string().min(1).max(128)).nullable().optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.evidence !== undefined && val.evidence_consent !== true) {
      ctx.addIssue({
        code: "custom",
        path: ["evidence_consent"],
        message: "evidence_consent must be true when evidence is provided",
        params: { problem: "evidence_consent_required" },
      });
    }
  });

/**
 * End-user DTO returned by /support/embed/tickets: strictly omits tenant_hash, end_user_ref, org_id, project_id.
 */
export const SupportEmbedTicketSchema = z
  .object({
    id: z.string().uuid(),
    conversation_id: z.string().uuid(),
    environment: SupportEnvironmentSchema,
    release_version: z.string().max(128).nullable(),
    release_version_unverified: z.boolean(),
    kind: SupportTicketKindSchema,
    title: z.string().min(1).max(SUPPORT_TICKET_TITLE_MAX_CHARS),
    description: z.string().min(1).max(SUPPORT_TICKET_DESCRIPTION_MAX_CHARS),
    evidence: z.record(z.string(), z.unknown()).nullable(),
    evidence_consent: z.boolean(),
    consent_at: z.string().nullable(),
    status: SupportTicketStatusSchema,
    created_at: z.string(),
  })
  .strict();

export const SupportEmbedTicketListQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
  })
  .strict();

export const SupportEmbedTicketListResponseSchema = z
  .object({
    items: z.array(SupportEmbedTicketSchema),
    limit: z.number().int(),
    offset: z.number().int(),
  })
  .strict();

export const SupportAdminTicketSchema = z
  .object({
    id: z.string().uuid(),
    product_id: z.string().uuid(),
    product_env_id: z.string().uuid(),
    environment: SupportEnvironmentSchema,
    conversation_id: z.string().uuid(),
    tenant_hash: SupportTenantHashSchema,
    end_user_ref: z.string().min(1).max(128),
    release_version: z.string().max(128).nullable(),
    release_version_unverified: z.boolean(),
    kind: SupportTicketKindSchema,
    title: z.string().min(1).max(SUPPORT_TICKET_TITLE_MAX_CHARS),
    description: z.string().min(1).max(SUPPORT_TICKET_DESCRIPTION_MAX_CHARS),
    evidence: z.record(z.string(), z.unknown()).nullable(),
    evidence_consent: z.boolean(),
    consent_at: z.string().nullable(),
    status: SupportTicketStatusSchema,
    created_at: z.string(),
    sla: SupportTicketSlaSchema,
    hotfix: SupportTicketHotfixSummarySchema.nullable(),
  })
  .strict();

export const SupportAdminTicketListQuerySchema = z
  .object({
    status: SupportTicketStatusSchema.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
  })
  .strict();

export const SupportAdminTicketListResponseSchema = z
  .object({
    items: z.array(SupportAdminTicketSchema),
    limit: z.number().int(),
    offset: z.number().int(),
  })
  .strict();

export type SupportTicketCreate = z.infer<typeof SupportTicketCreateSchema>;
export type SupportEmbedTicket = z.infer<typeof SupportEmbedTicketSchema>;
export type SupportEmbedTicketListQuery = z.infer<typeof SupportEmbedTicketListQuerySchema>;
export type SupportEmbedTicketListResponse = z.infer<typeof SupportEmbedTicketListResponseSchema>;
export type SupportAdminTicket = z.infer<typeof SupportAdminTicketSchema>;
export type SupportAdminTicketListQuery = z.infer<typeof SupportAdminTicketListQuerySchema>;
export type SupportAdminTicketListResponse = z.infer<typeof SupportAdminTicketListResponseSchema>;
