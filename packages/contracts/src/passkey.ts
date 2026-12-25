import { z } from "zod";
import { rejectNullBytes } from "./common";

export const PasskeyLabelSchema = rejectNullBytes(
  z
    .string()
    .transform((v) => v.trim())
    .pipe(z.string().min(1, "label cannot be empty").max(100, "label: at most 100 characters")),
);

export const PasskeyItemSchema = z.object({
  id: z.string().uuid(),
  label: z.string().nullable(),
  transports: z.array(z.string()),
  createdAt: z.string().datetime(),
  lastUsedAt: z.string().datetime().nullable(),
});

export type PasskeyItem = z.infer<typeof PasskeyItemSchema>;

export const PasskeyListResponseSchema = z.object({
  items: z.array(PasskeyItemSchema),
});

export type PasskeyListResponse = z.infer<typeof PasskeyListResponseSchema>;

export const PasskeyRegistrationVerifyRequestSchema = z
  .object({
    response: z
      .object({
        id: z.string().min(1).max(1024),
        rawId: z.string().min(1).max(1024),
        type: z.literal("public-key"),
        response: z
          .object({
            clientDataJSON: z.string().min(1).max(8192),
            attestationObject: z.string().min(1).max(32768),
            transports: z.array(z.string().max(64)).max(16).optional(),
          })
          .passthrough(),
        authenticatorAttachment: z.string().max(64).optional(),
        clientExtensionResults: z.record(z.string(), z.unknown()),
      })
      .passthrough(),
    label: PasskeyLabelSchema.optional(),
  })
  .strict();

export type PasskeyRegistrationVerifyRequest = z.infer<typeof PasskeyRegistrationVerifyRequestSchema>;

export const PasskeyDeleteResponseSchema = z.object({
  id: z.string().uuid(),
  revoked: z.literal(true),
});

export type PasskeyDeleteResponse = z.infer<typeof PasskeyDeleteResponseSchema>;

export const PasskeyStepUpVerifyRequestSchema = z
  .object({
    response: z
      .object({
        id: z.string().min(1).max(1024),
        rawId: z.string().min(1).max(1024),
        type: z.literal("public-key"),
        response: z
          .object({
            clientDataJSON: z.string().min(1).max(8192),
            authenticatorData: z.string().min(1).max(4096),
            signature: z.string().min(1).max(4096),
            userHandle: z.string().max(1024).optional(),
          })
          .passthrough(),
        authenticatorAttachment: z.string().max(64).optional(),
        clientExtensionResults: z.record(z.string(), z.unknown()),
      })
      .passthrough(),
  })
  .strict();

export type PasskeyStepUpVerifyRequest = z.infer<typeof PasskeyStepUpVerifyRequestSchema>;

export const PasskeyStepUpVerifyResponseSchema = z.object({
  verified: z.literal(true),
  stepUpExpiresAt: z.string().datetime(),
});

export type PasskeyStepUpVerifyResponse = z.infer<typeof PasskeyStepUpVerifyResponseSchema>;

export const WebAuthnOptionsResponseSchema = z.record(z.string(), z.unknown());
