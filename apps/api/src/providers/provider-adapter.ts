import type { CodingPatchInput, CodingPatchProposal } from "@aidevteam/contracts";

export interface AdapterLicense {
  provider: string;
  termsUrl: string;
  approvedBy: "D-2026-11-30-13";
  accountBinding: "org_api_key";
}

export interface ProviderAdapter {
  readonly id: string;
  readonly license: AdapterLicense;
  proposePatch(orgId: string, input: CodingPatchInput): Promise<CodingPatchProposal>;
}
