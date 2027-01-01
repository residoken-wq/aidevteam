import { z } from "zod";
import { ProviderSchema, type CodingPatchInput, type CodingPatchProposal } from "@aidevteam/contracts";
import type { CodingProposeOptions } from "./claude-coding-adapter";

/** Closed set of capabilities that provider coding adapters actually implement today. */
export const ADAPTER_CAPABILITIES = ["propose_patch"] as const;
export const AdapterCapabilitySchema = z.enum(ADAPTER_CAPABILITIES);
export type AdapterCapability = z.infer<typeof AdapterCapabilitySchema>;

export const AdapterAuthSchema = z
  .object({
    kind: z.literal("org_api_key"),
    secretSource: z.literal("secret_ref"),
  })
  .strict();
export type AdapterAuth = Readonly<z.infer<typeof AdapterAuthSchema>>;

export const AdapterLicenseSchema = z
  .object({
    provider: ProviderSchema,
    termsUrl: z.union([
      z.literal("UNVERIFIED"),
      z.string().url().refine((u) => u.startsWith("https://"), "termsUrl must use https:// or be UNVERIFIED"),
    ]),
    approvedBy: z.string().min(1),
    accountBinding: z.literal("org_api_key"),
  })
  .strict();
export type AdapterLicense = Readonly<z.infer<typeof AdapterLicenseSchema>>;

export const AdapterMetadataSchema = z
  .object({
    id: z.string().min(1),
    provider: ProviderSchema,
    capabilities: z.array(AdapterCapabilitySchema),
    auth: AdapterAuthSchema,
    license: AdapterLicenseSchema,
  })
  .strict();

export interface AdapterMetadata {
  readonly id: string;
  readonly provider: z.infer<typeof ProviderSchema>;
  readonly capabilities: readonly AdapterCapability[];
  readonly auth: AdapterAuth;
  readonly license: AdapterLicense;
}

/** Validates adapter metadata against `AdapterMetadataSchema` and returns a deeply frozen object. */
export function buildAdapterMetadata(input: AdapterMetadata): AdapterMetadata {
  const parsed = AdapterMetadataSchema.parse(input);
  return Object.freeze({
    id: parsed.id,
    provider: parsed.provider,
    capabilities: Object.freeze([...parsed.capabilities]),
    auth: Object.freeze({ ...parsed.auth }),
    license: Object.freeze({ ...parsed.license }),
  });
}

/** Single provider adapter contract used by all coding adapters and the adapter registry. */
export interface ProviderAdapter {
  readonly metadata: AdapterMetadata;
  proposePatch(orgId: string, input: CodingPatchInput, options?: CodingProposeOptions): Promise<CodingPatchProposal>;
}
