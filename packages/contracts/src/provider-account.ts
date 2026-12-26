import { z } from "zod";
import { DescriptionSchema, ListQuerySchema, NameSchema, rejectNullBytes, SlugSchema } from "./common";

/**
 * Provider account contracts (P2-07, MO-06b).
 * secret_ref is managed exclusively by Platform Operator via admin CLI (ADR-010 §2.2);
 * org API never accepts secretRef on create/update and only returns secretRefStatus ("configured" | "missing").
 * Requests are .strict(): org id or secretRef in the body is rejected.
 */
/** "openai" covers OpenAI Codex (D-2026-11-26-11). */
export const PROVIDERS = ["anthropic", "openai", "google", "github", "other"] as const;
export const ProviderSchema = z.enum(PROVIDERS);

export const LICENSE_STATUSES = ["approved", "unverified", "prohibited"] as const;
export const LicenseStatusSchema = z.enum(LICENSE_STATUSES);
export type LicenseStatus = z.infer<typeof LicenseStatusSchema>;

export const PROVIDER_USAGE_MODES = ["api", "assisted"] as const;
export const ProviderUsageModeSchema = z.enum(PROVIDER_USAGE_MODES);
export type ProviderUsageMode = z.infer<typeof ProviderUsageModeSchema>;

export const SECRET_REF_STATUSES = ["configured", "missing"] as const;
export const SecretRefStatusSchema = z.enum(SECRET_REF_STATUSES);
export type SecretRefStatus = z.infer<typeof SecretRefStatusSchema>;

export const SECRET_REF_OPERATOR_ONLY_MESSAGE =
  "secretRef cannot be set via org API; only Platform Operator can set it via admin CLI";

export const ProviderAccountLicenseChangeSchema = z
  .object({
    licenseStatus: LicenseStatusSchema,
  })
  .strict();
export type ProviderAccountLicenseChange = z.infer<typeof ProviderAccountLicenseChangeSchema>;

export const ProviderAccountUsageModeChangeSchema = z
  .object({
    usageMode: ProviderUsageModeSchema,
  })
  .strict();
export type ProviderAccountUsageModeChange = z.infer<typeof ProviderAccountUsageModeChangeSchema>;

export const ProviderAccountCreateSchema = z
  .object({
    slug: SlugSchema,
    name: NameSchema,
    provider: ProviderSchema,
    description: DescriptionSchema.optional(),
  })
  .strict();

export const ProviderAccountUpdateSchema = z
  .object({
    name: NameSchema.optional(),
    description: DescriptionSchema.nullable().optional(),
  })
  .strict()
  .refine((v) => v.name !== undefined || v.description !== undefined, "nothing to update");

export const ProviderAccountSchema = z
  .object({
    slug: SlugSchema,
    name: z.string(),
    provider: ProviderSchema,
    usageMode: ProviderUsageModeSchema,
    secretRefStatus: SecretRefStatusSchema,
    keyHint: z.string().length(4).nullable(),
    description: z.string().nullable(),
    licenseStatus: LicenseStatusSchema,
    createdAt: z.string(),
    updatedAt: z.string(),
    archivedAt: z.string().nullable(),
  })
  .strict();

export const ProviderAccountSecretSetSchema = z
  .object({
    apiKey: rejectNullBytes(
      z
        .string()
        .min(16, "invalid_api_key")
        .max(512, "invalid_api_key")
        .regex(/^[\x21-\x7e]+$/, "invalid_api_key"),
    ),
  })
  .strict();
export type ProviderAccountSecretSet = z.infer<typeof ProviderAccountSecretSetSchema>;

export const ProviderAccountSecretSetResponseSchema = z
  .object({
    status: z.literal("configured"),
    keyHint: z.string().length(4),
    kekVersion: z.number().int().positive(),
    updatedAt: z.string(),
  })
  .strict();
export type ProviderAccountSecretSetResponse = z.infer<typeof ProviderAccountSecretSetResponseSchema>;

export const ProviderAccountSecretClearResponseSchema = z
  .object({
    status: z.literal("missing"),
  })
  .strict();
export type ProviderAccountSecretClearResponse = z.infer<typeof ProviderAccountSecretClearResponseSchema>;

export const ProviderAccountListQuerySchema = ListQuerySchema;

export type ProviderAccount = z.infer<typeof ProviderAccountSchema>;
