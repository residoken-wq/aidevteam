import { NotFoundException } from "@nestjs/common";
import type { Pool } from "@aidevteam/db";
import { describe, expect, it, vi } from "vitest";
import { loadConfig } from "../../src/config";
import { SupportEvidenceService } from "../../src/support/evidence/support-evidence.service";
import { testConfig } from "../helpers";

const baseEnv: NodeJS.ProcessEnv = {
  DATABASE_URL: "postgres://postgres@127.0.0.1:55432/aidevteam_test",
  PUBLIC_BASE_URL: "https://cc.example.com",
  GITHUB_OAUTH_CLIENT_ID: "Iv1.testclientid",
  GITHUB_OAUTH_CLIENT_SECRET: "fake-client-secret-for-tests-only",
};

describe("SUPPORT_EVIDENCE_CONNECTORS_ENABLED flag (P8-06C)", () => {
  it("defaults to false and is only enabled when strictly 'true'", () => {
    expect(loadConfig(baseEnv).supportEvidenceConnectors?.enabled).toBe(false);
    expect(
      loadConfig({ ...baseEnv, SUPPORT_EVIDENCE_CONNECTORS_ENABLED: "false" })
        .supportEvidenceConnectors?.enabled,
    ).toBe(false);
    expect(
      loadConfig({ ...baseEnv, SUPPORT_EVIDENCE_CONNECTORS_ENABLED: "1" })
        .supportEvidenceConnectors?.enabled,
    ).toBe(false);
    expect(
      loadConfig({ ...baseEnv, SUPPORT_EVIDENCE_CONNECTORS_ENABLED: "true" })
        .supportEvidenceConnectors?.enabled,
    ).toBe(true);
  });

  it("throws 404 without querying DB, resolving secrets, or calling fetch when disabled", async () => {
    const querySpy = vi.fn();
    const secretSpy = vi.fn();
    const fetchSpy = vi.fn();

    const service = new SupportEvidenceService(
      { query: querySpy } as unknown as Pool,
      testConfig({ supportEvidenceConnectors: { enabled: false } }),
      secretSpy,
      fetchSpy as unknown as typeof fetch,
    );

    const orgId = "11111111-1111-4111-8111-111111111111";
    const prodId = "22222222-2222-4222-8222-222222222222";
    const envId = "33333333-3333-4333-8333-333333333333";
    const ticketId = "44444444-4444-4444-8444-444444444444";

    await expect(service.getSentryConnectorConfig(orgId, prodId, envId)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      service.putSentryConnectorConfig(
        orgId,
        { userId: orgId, githubUserId: 900000001 },
        prodId,
        envId,
        {},
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.listTicketEvidenceLinks(orgId, { userId: orgId, githubUserId: 900000001 }, prodId, ticketId),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.fetchAndLinkTicketEvidence(
        orgId,
        {
          userId: orgId,
          githubUserId: 900000001,
          permissions: new Set(["support_ticket:read", "task:write"]),
        },
        prodId,
        ticketId,
        { provider: "sentry" },
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.fetchAndLinkTicketEvidence(
        orgId,
        {
          userId: orgId,
          githubUserId: 900000001,
          permissions: new Set(["support_ticket:read", "task:write"]),
        },
        prodId,
        ticketId,
        {
          provider: "posthog",
          external_url: "https://us.posthog.com/project/1/replay/sess-01",
          external_ref_id: "sess-01",
        },
      ),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(querySpy).toHaveBeenCalledTimes(0);
    expect(secretSpy).toHaveBeenCalledTimes(0);
    expect(fetchSpy).toHaveBeenCalledTimes(0);
  });
});
