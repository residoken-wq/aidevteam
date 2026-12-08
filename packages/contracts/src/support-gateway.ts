import { z } from "zod";
import { NameSchema, rejectNullBytes, SlugSchema } from "./common";
import { checkSecretRef, looksLikeSecret, SecretRefSchema } from "./secret-ref";
import {
  AllowedOriginSchema,
  IDENTITY_TOKEN_MAX_BYTES,
  PublishableKeyIdSchema,
  SupportEnvironmentSchema,
  SupportProductSlugSchema,
  SupportProductStatusSchema,
  SupportReleaseRefSchema,
  SupportSemverSchema,
} from "./support-registry";

/**
 * Support gateway & Product Registry API contracts (P8-02A).
 * Pure Zod schemas only (safe for both browser and server bundles).
 */

export const SUPPORT_MESSAGE_MAX_CHARS = 4000;
export const SUPPORT_CONVERSATION_TTL_SECONDS = 2 * 60 * 60;
export const SUPPORT_CONVERSATION_HISTORY_LIMIT = 50;
export const SUPPORT_SDK_VERSION = "1.0.0";

const SUPPORT_ENV_SECRET_REF_RE = /^env:AIDEV_SECRET_SUPPORT_[A-Z0-9_]{1,56}$/;
const SUPPORT_FILE_SECRET_REF_RE = /^file:\/run\/secrets\/support-[a-z0-9][a-z0-9._-]{0,55}$/;

export function isSupportSecretRefAllowed(value: string): boolean {
  if (!checkSecretRef(value).ok) return false;
  return (
    SUPPORT_ENV_SECRET_REF_RE.test(value) ||
    (SUPPORT_FILE_SECRET_REF_RE.test(value) && !value.includes(".."))
  );
}

/**
 * Support-specific secret_ref allowlist (P8-02A decision 4):
 * only `env:AIDEV_SECRET_SUPPORT_<NAME>` and `file:/run/secrets/support-<name>`.
 * Error messages never echo the submitted value.
 */
export const SupportSecretRefSchema = z.string().superRefine((value, ctx) => {
  if (isSupportSecretRefAllowed(value)) return;
  const problem = looksLikeSecret(value) ? "secret_like" : "invalid_format";
  ctx.addIssue({
    code: "custom",
    message:
      problem === "secret_like"
        ? "This looks like a secret value. Store the secret on the server and enter a support secret reference (env:AIDEV_SECRET_SUPPORT_… or file:/run/secrets/support-…)."
        : "identity_verification_secret_ref must be env:AIDEV_SECRET_SUPPORT_<NAME> or file:/run/secrets/support-<name>",
    params: { problem },
  });
});

export const SupportAllowedOriginsSchema = z
  .array(AllowedOriginSchema)
  .min(1)
  .max(20)
  .refine((origins) => new Set(origins).size === origins.length, "allowed_origins must be unique");

export const SupportProductCreateSchema = z
  .object({
    product_slug: SupportProductSlugSchema,
    display_name: NameSchema,
    status: z.enum(["active", "disabled"]).default("active").optional(),
  })
  .strict();

export const SupportProductUpdateSchema = z
  .object({
    display_name: NameSchema.optional(),
    status: SupportProductStatusSchema.optional(),
  })
  .strict()
  .refine((v) => v.display_name !== undefined || v.status !== undefined, "nothing to update");

export const SupportProductSchema = z
  .object({
    id: z.string().uuid(),
    project_slug: SlugSchema,
    product_slug: SupportProductSlugSchema,
    display_name: z.string(),
    status: SupportProductStatusSchema,
    created_at: z.string(),
    updated_at: z.string(),
  })
  .strict();

export const SupportProductListQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
    include_archived: z.enum(["true", "false"]).default("false"),
  })
  .strict();

export const SupportProductListResponseSchema = z
  .object({
    items: z.array(SupportProductSchema),
    limit: z.number().int(),
    offset: z.number().int(),
  })
  .strict();

export const SupportProductEnvironmentCreateSchema = z
  .object({
    environment: SupportEnvironmentSchema,
    allowed_origins: SupportAllowedOriginsSchema,
    identity_verification_secret_ref: SupportSecretRefSchema,
  })
  .strict();

export const SupportProductEnvironmentUpdateSchema = z
  .object({
    allowed_origins: SupportAllowedOriginsSchema.optional(),
    identity_verification_secret_ref: SupportSecretRefSchema.optional(),
  })
  .strict()
  .refine(
    (v) => v.allowed_origins !== undefined || v.identity_verification_secret_ref !== undefined,
    "nothing to update",
  );

export const SupportProductEnvironmentSchema = z
  .object({
    id: z.string().uuid(),
    environment: SupportEnvironmentSchema,
    allowed_origins: z.array(AllowedOriginSchema),
    publishable_key_id: PublishableKeyIdSchema,
    identity_verification_secret_ref: SecretRefSchema,
    created_at: z.string(),
    updated_at: z.string(),
  })
  .strict();

export const SupportProductEnvironmentListResponseSchema = z
  .object({
    items: z.array(SupportProductEnvironmentSchema),
  })
  .strict();

export const SupportProductEnvironmentDeleteResponseSchema = z
  .object({
    deleted: z.literal(true),
  })
  .strict();

export const SupportProductReleaseCreateSchema = SupportReleaseRefSchema;

export const SupportProductReleaseSchema = z
  .object({
    id: z.string().uuid(),
    environment: SupportEnvironmentSchema,
    release_version: SupportSemverSchema,
    target_sha: z.string().regex(/^[0-9a-f]{40}$/),
    release_manifest_digest: z
      .string()
      .regex(/^sha256:[0-9a-f]{64}$/)
      .nullable(),
    deployed_at: z.string(),
    created_at: z.string(),
  })
  .strict();

export const SupportProductReleaseListQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
  })
  .strict();

export const SupportProductReleaseListResponseSchema = z
  .object({
    items: z.array(SupportProductReleaseSchema),
    limit: z.number().int(),
    offset: z.number().int(),
  })
  .strict();

export const SupportEmbedMessageRoleSchema = z.enum(["end_user", "system"]);

export const SupportEmbedMessageSchema = z
  .object({
    id: z.string().uuid(),
    role: SupportEmbedMessageRoleSchema,
    body: z.string().min(1).max(SUPPORT_MESSAGE_MAX_CHARS),
    created_at: z.string(),
  })
  .strict();

export const SupportEmbedHandshakeRequestSchema = z
  .object({
    publishable_key_id: PublishableKeyIdSchema,
    host_origin: rejectNullBytes(z.string().min(1).max(255)),
    sdk_version: rejectNullBytes(z.string().min(1).max(64)),
    release_version: rejectNullBytes(z.string().min(1).max(128)).nullable().optional(),
    identity_token: rejectNullBytes(z.string().min(1).max(IDENTITY_TOKEN_MAX_BYTES)).optional(),
  })
  .strict();

export const SupportEmbedHandshakeResponseSchema = z
  .object({
    conversation_id: z.string().uuid(),
    conversation_token: z.string().min(32).max(128),
    expires_at: z.string(),
    anonymous: z.boolean(),
    product_slug: SupportProductSlugSchema,
    environment: SupportEnvironmentSchema,
    release_version: z.string().max(128).nullable(),
    release_version_unverified: z.boolean(),
    messages: z.array(SupportEmbedMessageSchema).max(SUPPORT_CONVERSATION_HISTORY_LIMIT),
  })
  .strict();

export const SupportEmbedMessageCreateSchema = z
  .object({
    body: rejectNullBytes(
      z
        .string()
        .transform((v) => v.trim())
        .pipe(
          z
            .string()
            .min(1, "body is required")
            .max(SUPPORT_MESSAGE_MAX_CHARS, `body: at most ${SUPPORT_MESSAGE_MAX_CHARS} characters`),
        ),
    ),
  })
  .strict();

export const SupportEmbedMessageCreateResponseSchema = z
  .object({
    conversation_id: z.string().uuid(),
    user_message: SupportEmbedMessageSchema,
    system_message: SupportEmbedMessageSchema,
  })
  .strict();

export const SupportEmbedMessageListQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();

export const SupportEmbedMessageListResponseSchema = z
  .object({
    conversation_id: z.string().uuid(),
    items: z.array(SupportEmbedMessageSchema),
  })
  .strict();

export const SupportEmbedFramePolicyQuerySchema = z
  .object({
    publishable_key_id: PublishableKeyIdSchema,
  })
  .strict();

export const SupportEmbedFramePolicyResponseSchema = z
  .object({
    allowed_origins: SupportAllowedOriginsSchema,
  })
  .strict();

export const SupportEmbedInitMessageSchema = z
  .object({
    type: z.literal("aidev-support:init"),
    publishable_key_id: PublishableKeyIdSchema,
    identity_token: rejectNullBytes(z.string().min(1).max(IDENTITY_TOKEN_MAX_BYTES)).optional(),
    release_version: rejectNullBytes(z.string().min(1).max(128)).nullable().optional(),
  })
  .strict();

export const SupportEmbedReadyEventSchema = z
  .object({
    type: z.literal("aidev-support:ready"),
    code: rejectNullBytes(z.string().min(1).max(64)),
  })
  .strict();

export const SupportEmbedErrorEventSchema = z
  .object({
    type: z.literal("aidev-support:error"),
    code: rejectNullBytes(z.string().min(1).max(64)),
  })
  .strict();

export const SupportEmbedHostEventSchema = z.discriminatedUnion("type", [
  SupportEmbedReadyEventSchema,
  SupportEmbedErrorEventSchema,
]);

export type SupportProductCreate = z.infer<typeof SupportProductCreateSchema>;
export type SupportProductUpdate = z.infer<typeof SupportProductUpdateSchema>;
export type SupportProduct = z.infer<typeof SupportProductSchema>;
export type SupportProductListQuery = z.infer<typeof SupportProductListQuerySchema>;
export type SupportProductListResponse = z.infer<typeof SupportProductListResponseSchema>;
export type SupportProductEnvironmentCreate = z.infer<typeof SupportProductEnvironmentCreateSchema>;
export type SupportProductEnvironmentUpdate = z.infer<typeof SupportProductEnvironmentUpdateSchema>;
export type SupportProductEnvironment = z.infer<typeof SupportProductEnvironmentSchema>;
export type SupportProductEnvironmentListResponse = z.infer<typeof SupportProductEnvironmentListResponseSchema>;
export type SupportProductEnvironmentDeleteResponse = z.infer<typeof SupportProductEnvironmentDeleteResponseSchema>;
export type SupportProductReleaseCreate = z.infer<typeof SupportProductReleaseCreateSchema>;
export type SupportProductRelease = z.infer<typeof SupportProductReleaseSchema>;
export type SupportProductReleaseListQuery = z.infer<typeof SupportProductReleaseListQuerySchema>;
export type SupportProductReleaseListResponse = z.infer<typeof SupportProductReleaseListResponseSchema>;
export type SupportEmbedMessageRole = z.infer<typeof SupportEmbedMessageRoleSchema>;
export type SupportEmbedMessage = z.infer<typeof SupportEmbedMessageSchema>;
export type SupportEmbedHandshakeRequest = z.infer<typeof SupportEmbedHandshakeRequestSchema>;
export type SupportEmbedHandshakeResponse = z.infer<typeof SupportEmbedHandshakeResponseSchema>;
export type SupportEmbedMessageCreate = z.infer<typeof SupportEmbedMessageCreateSchema>;
export type SupportEmbedMessageCreateResponse = z.infer<typeof SupportEmbedMessageCreateResponseSchema>;
export type SupportEmbedMessageListQuery = z.infer<typeof SupportEmbedMessageListQuerySchema>;
export type SupportEmbedMessageListResponse = z.infer<typeof SupportEmbedMessageListResponseSchema>;
export type SupportEmbedFramePolicyQuery = z.infer<typeof SupportEmbedFramePolicyQuerySchema>;
export type SupportEmbedFramePolicyResponse = z.infer<typeof SupportEmbedFramePolicyResponseSchema>;
export type SupportEmbedInitMessage = z.infer<typeof SupportEmbedInitMessageSchema>;
export type SupportEmbedHostEvent = z.infer<typeof SupportEmbedHostEventSchema>;
