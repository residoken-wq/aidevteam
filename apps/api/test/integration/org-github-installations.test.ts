import { createHmac, randomUUID } from "node:crypto";
import {
  addOrgGithubInstallation,
  addToAllowlist,
  createOrg,
  createPool,
  linkProjectRepoById,
  migrateUp,
  ProjectRepoLinkError,
  revokeOrgGithubInstallation,
  type Pool,
} from "@aidevteam/db";
import { ConflictException } from "@nestjs/common";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GithubInstallationRepoSyncService,
  type InstallationRepoSyncClient,
} from "../../src/github/installation-repo-sync.service";
import {
  installationForOrg,
  installationForRepo,
  orgForInstallation,
  type LegacyInstallationFallback,
} from "../../src/github/org-installation";
import { GithubSyncService } from "../../src/github/sync/sync.service";
import { WebhookService } from "../../src/github/webhook.service";
import { RateLimitService } from "../../src/rate-limit";
import { testConfig } from "../helpers";

const WEBHOOK_SECRET = "test-webhook-secret-mo07-only-for-test";
const ALLOWLISTED_USER_ID = 900000701;

function signWebhook(rawBody: Buffer): string {
  const digest = createHmac("sha256", WEBHOOK_SECRET).update(rawBody).digest("hex");
  return `sha256=${digest}`;
}

describe("Per-org GitHub App installations (MO-07, ADR-011 §5)", { timeout: 60_000 }, () => {
  let pool: Pool;
  let orgAId: string;
  let orgBId: string;
  let projAId: string;
  let actorUserId: string;

  beforeAll(async () => {
    const url = process.env.TEST_DATABASE_URL;
    if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) {
      throw new Error("TEST_DATABASE_URL with a *_test database is required");
    }
    pool = createPool(url, { max: 20 });
    await pool.query("DROP SCHEMA public CASCADE");
    await pool.query("CREATE SCHEMA public");
    await migrateUp(pool);

    orgAId = await createOrg(pool, "alpha-test", "Alpha Test");
    orgBId = await createOrg(pool, "beta-test", "Beta Test");
    await addToAllowlist(pool, ALLOWLISTED_USER_ID, "Test User 01");
    actorUserId = (
      await pool.query<{ id: string }>(
        `INSERT INTO users (github_user_id, github_login)
         VALUES ($1, 'test-user-01')
         RETURNING id`,
        [ALLOWLISTED_USER_ID],
      )
    ).rows[0]!.id;

    projAId = (
      await pool.query<{ id: string }>(
        `INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-alpha', 'Proj Alpha') RETURNING id`,
        [orgAId],
      )
    ).rows[0]!.id;
    await pool.query<{ id: string }>(
      `INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-beta', 'Proj Beta') RETURNING id`,
      [orgBId],
    );

    await pool.query(
      `INSERT INTO github_repositories (id, installation_id, full_name, private, archived, default_branch)
       VALUES
         (9100001, 910001, 'alpha-test/repo-a', false, false, 'main'),
         (9100002, 910002, 'beta-test/repo-b', false, false, 'main')`,
    );
  });

  beforeEach(async () => {
    await pool.query("DELETE FROM project_repositories");
    await pool.query("DELETE FROM github_webhook_deliveries");
    await pool.query("DELETE FROM org_github_installations");
    await pool.query("DELETE FROM rate_limit_hits");
    // Reset repo sync cooldown between tests by using a fresh org or checking only new audits;
    // since audit_events is append-only, tests that check sync cooldown run in isolation or use unique orgs.
  });

  afterAll(async () => {
    await pool.end();
  });

  it("resolves per-org installations, ignores revoked rows, and fails closed without GITHUB_APP_INSTALLATION_ORG", async () => {
    const legacyNoOrg: LegacyInstallationFallback = { installationId: 910999, installationOrgSlug: null };
    const legacyAlpha: LegacyInstallationFallback = { installationId: 910999, installationOrgSlug: "alpha-test" };

    // Without GITHUB_APP_INSTALLATION_ORG, legacy installationId is never used
    expect(await installationForOrg(pool, orgAId, legacyNoOrg)).toBeNull();
    expect(await installationForOrg(pool, orgBId, legacyNoOrg)).toBeNull();
    expect(await orgForInstallation(pool, 910999, legacyNoOrg)).toBeNull();

    // With GITHUB_APP_INSTALLATION_ORG=alpha-test, only alpha-test can use legacy installationId
    expect(await installationForOrg(pool, orgAId, legacyAlpha)).toBe(910999);
    expect(await installationForOrg(pool, orgBId, legacyAlpha)).toBeNull();
    expect(await orgForInstallation(pool, 910999, legacyAlpha)).toBe(orgAId);

    // Explicit per-org binding in org_github_installations
    await addOrgGithubInstallation(pool, {
      orgSlug: "alpha-test",
      installationId: 910001,
      accountLogin: "alpha-test",
      githubUserId: ALLOWLISTED_USER_ID,
    });
    expect(await installationForOrg(pool, orgAId, legacyNoOrg)).toBe(910001);
    expect(await installationForRepo(pool, orgAId, 9100001, legacyNoOrg)).toBe(910001);
    expect(await installationForRepo(pool, orgAId, 9100002, legacyNoOrg)).toBeNull();

    // Revoking installation disables it everywhere
    await revokeOrgGithubInstallation(pool, {
      installationId: 910001,
      githubUserId: ALLOWLISTED_USER_ID,
    });
    expect(await installationForOrg(pool, orgAId, legacyNoOrg)).toBeNull();
    expect(await installationForRepo(pool, orgAId, 9100001, legacyNoOrg)).toBeNull();
    expect(await orgForInstallation(pool, 910001, legacyNoOrg)).toBeNull();
  });

  it("routes webhooks by installation_id, ignores unknown/revoked installations with audit, and isolates org data", async () => {
    await addOrgGithubInstallation(pool, {
      orgSlug: "alpha-test",
      installationId: 910001,
      accountLogin: "alpha-test",
      githubUserId: ALLOWLISTED_USER_ID,
    });
    await addOrgGithubInstallation(pool, {
      orgSlug: "beta-test",
      installationId: 910002,
      accountLogin: "beta-test",
      githubUserId: ALLOWLISTED_USER_ID,
    });
    await linkProjectRepoById(pool, {
      orgId: orgAId,
      projectId: projAId,
      projectSlug: "proj-alpha",
      repoFullName: "alpha-test/repo-a",
    });

    const cfg = testConfig({
      databaseUrl: process.env.TEST_DATABASE_URL!,
      githubWebhook: { enabled: true, secret: WEBHOOK_SECRET, appId: null },
    });
    const rateLimit = new RateLimitService(pool);
    const webhookSvc = new WebhookService(pool, cfg, rateLimit);

    // 1. Unknown installation -> stored with org_id = NULL, ignored/skipped, audit written
    const unknownDeliveryId = randomUUID();
    const unknownRaw = Buffer.from(
      JSON.stringify({
        action: "opened",
        installation: { id: 999999 },
        repository: { id: 9100001, full_name: "alpha-test/repo-a" },
      }),
    );
    const unknownRes = await webhookSvc.receive({
      rawBody: unknownRaw,
      signature256: signWebhook(unknownRaw),
      event: "pull_request",
      deliveryId: unknownDeliveryId,
      targetType: undefined,
      targetId: undefined,
      hookId: undefined,
      clientIp: "127.0.0.1",
    });
    expect(unknownRes).toEqual({ kind: "handled", httpStatus: 202, body: { status: "ignored" } });

    const unknownRow = await pool.query<{ org_id: string | null; status: string; process_state: string }>(
      `SELECT org_id, status, process_state FROM github_webhook_deliveries WHERE delivery_id = $1`,
      [unknownDeliveryId],
    );
    expect(unknownRow.rows[0]).toEqual({ org_id: null, status: "ignored", process_state: "skipped" });

    const unknownAudit = await pool.query<{ action: string }>(
      `SELECT action FROM audit_events WHERE action = 'github.webhook_unknown_installation' AND request_id = $1`,
      [unknownDeliveryId],
    );
    expect(unknownAudit.rows).toHaveLength(1);

    // 2. Beta installation webhook targeting Alpha's linked repo -> attributed to Beta, skipped by sync guard (Alpha repo untouched)
    const betaDeliveryId = randomUUID();
    const betaRaw = Buffer.from(
      JSON.stringify({
        action: "edited",
        installation: { id: 910002 },
        repository: {
          id: 9100001,
          full_name: "alpha-test/hijacked-name",
          private: true,
          archived: false,
          default_branch: "main",
        },
      }),
    );
    const betaRes = await webhookSvc.receive({
      rawBody: betaRaw,
      signature256: signWebhook(betaRaw),
      event: "repository",
      deliveryId: betaDeliveryId,
      targetType: undefined,
      targetId: undefined,
      hookId: undefined,
      clientIp: "127.0.0.1",
    });
    expect(betaRes).toEqual({ kind: "handled", httpStatus: 202, body: { status: "accepted" } });

    const betaRow = await pool.query<{ org_id: string | null }>(
      `SELECT org_id FROM github_webhook_deliveries WHERE delivery_id = $1`,
      [betaDeliveryId],
    );
    expect(betaRow.rows[0]?.org_id).toBe(orgBId);

    const syncSvc = new GithubSyncService(pool);
    await syncSvc.processBatch(10);

    const alphaRepo = await pool.query<{ full_name: string }>(
      `SELECT full_name FROM github_repositories WHERE id = 9100001`,
    );
    expect(alphaRepo.rows[0]?.full_name).toBe("alpha-test/repo-a");
  });

  it("rejects linking a repo whose installation belongs to another org or is revoked", async () => {
    await addOrgGithubInstallation(pool, {
      orgSlug: "alpha-test",
      installationId: 910001,
      accountLogin: "alpha-test",
      githubUserId: ALLOWLISTED_USER_ID,
    });
    await addOrgGithubInstallation(pool, {
      orgSlug: "beta-test",
      installationId: 910002,
      accountLogin: "beta-test",
      githubUserId: ALLOWLISTED_USER_ID,
    });

    await expect(
      linkProjectRepoById(pool, {
        orgId: orgAId,
        projectId: projAId,
        projectSlug: "proj-alpha",
        repoFullName: "beta-test/repo-b",
      }),
    ).rejects.toMatchObject({ name: ProjectRepoLinkError.name, code: "repo_linked_other_org" });

    // Revoking alpha-test installation also prevents linking alpha-test/repo-a
    await revokeOrgGithubInstallation(pool, {
      installationId: 910001,
      githubUserId: ALLOWLISTED_USER_ID,
    });
    await expect(
      linkProjectRepoById(pool, {
        orgId: orgAId,
        projectId: projAId,
        projectSlug: "proj-alpha",
        repoFullName: "alpha-test/repo-a",
      }),
    ).rejects.toMatchObject({ name: ProjectRepoLinkError.name, code: "repo_linked_other_org" });
  });

  it("isolates repo sync cooldown and lock per org, and rejects org without installation (409)", async () => {
    await addOrgGithubInstallation(pool, {
      orgSlug: "alpha-test",
      installationId: 910001,
      accountLogin: "alpha-test",
      githubUserId: ALLOWLISTED_USER_ID,
    });

    const getToken = vi.fn(async () => "fake-token");
    const stubClient: InstallationRepoSyncClient = {
      installationId: 910001,
      tokenProvider: { getToken },
      github: { listInstallationRepositories: async () => [] },
    };
    const cfg = testConfig({ databaseUrl: process.env.TEST_DATABASE_URL! });
    const syncSvc = new GithubInstallationRepoSyncService(pool, cfg, undefined, null, stubClient);

    // Beta has no installation -> 409 github_installation_not_configured
    const betaErr = await syncSvc
      .sync({
        orgId: orgBId,
        projectSlug: "proj-beta",
        actorUserId,
        actorGithubUserId: ALLOWLISTED_USER_ID,
        requestId: null,
      })
      .catch((e: unknown) => e);
    expect(betaErr).toBeInstanceOf(ConflictException);

    // Add Beta installation and sync Alpha -> Beta is NOT in cooldown
    await addOrgGithubInstallation(pool, {
      orgSlug: "beta-test",
      installationId: 910002,
      accountLogin: "beta-test",
      githubUserId: ALLOWLISTED_USER_ID,
    });

    await syncSvc.sync({
      orgId: orgAId,
      projectSlug: "proj-alpha",
      actorUserId,
      actorGithubUserId: ALLOWLISTED_USER_ID,
      requestId: null,
    });

    const betaRes = await syncSvc.sync({
      orgId: orgBId,
      projectSlug: "proj-beta",
      actorUserId,
      actorGithubUserId: ALLOWLISTED_USER_ID,
      requestId: null,
    });
    expect(betaRes).toEqual({ seen: 0, upserted: 0 });
    expect(getToken).toHaveBeenNthCalledWith(1, { metadata: "read" }, 910001);
    expect(getToken).toHaveBeenNthCalledWith(2, { metadata: "read" }, 910002);
  });
});
