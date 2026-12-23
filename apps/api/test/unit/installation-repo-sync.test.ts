import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { Pool, PoolClient } from "@aidevteam/db";
import type { Request } from "express";
import { generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { GithubHttpError } from "../../src/github/client/errors";
import {
  GithubHttpClient,
  type GithubApiInstallationRepository,
} from "../../src/github/client/github-http";
import { INSTALLATION_REPO_LIST_GITHUB_PERMISSIONS } from "../../src/github/client/installation-token";
import {
  GithubInstallationRepoSyncService,
  type InstallationRepoSyncClient,
} from "../../src/github/installation-repo-sync.service";
import { ProjectGithubController } from "../../src/github/project-github.controller";
import { setAuth } from "../../src/rbac/auth-context";
import { testConfig } from "../helpers";

const ORG_A = "a0000000-0000-4000-8000-000000000001";
const ORG_B = "a0000000-0000-4000-8000-000000000002";
const PROJ_A = "p0000000-0000-4000-8000-000000000001";

function makeReq(orgId = ORG_A, userId = "user-1", githubUserId = 900000001): Request {
  const req = { headers: { "x-request-id": "req-uxr16-1" } } as unknown as Request;
  setAuth(req, {
    sessionId: "sess-1",
    userId,
    githubUserId,
    githubLogin: "test-user-01",
    memberships: [{ orgId, orgSlug: "org-test-a", timezone: "Asia/Ho_Chi_Minh", roles: ["org_admin"] }],
    platformAdmin: false,
    org: {
      orgId,
      orgSlug: "org-test-a",
      timezone: "Asia/Ho_Chi_Minh",
      roles: ["org_admin"],
      permissions: new Set(["project:repo_link", "project:read"]),
    },
  });
  return req;
}

function createMockDb(opts: { lockAcquired?: boolean; cooldownHit?: boolean; installationId?: number | null } = {}) {
  const txLog: string[] = [];
  const upserts: unknown[][] = [];
  const audits: unknown[][] = [];
  let released = false;
  const mockInstallationId = opts.installationId === undefined ? 187716338 : opts.installationId;

  const queryFn = async (sql: string, params: unknown[] = []) => {
    if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
      txLog.push(sql);
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes("FROM org_github_installations")) {
      return mockInstallationId !== null
        ? { rows: [{ installation_id: String(mockInstallationId) }], rowCount: 1 }
        : { rows: [], rowCount: 0 };
    }
    if (sql.includes("FROM orgs WHERE id = $1 AND slug = $2")) {
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes("pg_try_advisory_xact_lock")) {
      return { rows: [{ acquired: opts.lockAcquired ?? true }], rowCount: 1 };
    }
    if (sql.includes("FROM audit_events") && sql.includes("github.repos_synced")) {
      return { rows: opts.cooldownHit ? [{ occurred_at: new Date() }] : [], rowCount: opts.cooldownHit ? 1 : 0 };
    }
    if (sql.includes("INSERT INTO github_repositories")) {
      upserts.push(params);
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes("INSERT INTO audit_events")) {
      audits.push(params);
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes("SELECT id, slug, archived_at FROM projects WHERE org_id = $1 AND slug = $2")) {
      if (params[0] === ORG_A && params[1] === "proj-a") {
        return { rows: [{ id: PROJ_A, slug: "proj-a", archived_at: null }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
    throw new Error(`Unexpected SQL in mock: ${sql}`);
  };

  const client = {
    query: queryFn,
    release: () => {
      released = true;
    },
  } as unknown as PoolClient;

  const pool = {
    query: queryFn,
    connect: async () => client,
  } as unknown as Pool;

  return { pool, txLog, upserts, audits, isReleased: () => released };
}

describe("GithubInstallationRepoSyncService & ProjectGithubController sync (UXR-16)", () => {
  it("returns 503 github_app_not_configured when appId, installationId, or private key is missing/invalid", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "uxr16-sync-"));
    const emptyFile = path.join(tmpDir, "empty.pem");
    const badFile = path.join(tmpDir, "bad.pem");
    fs.writeFileSync(emptyFile, "", "utf8");
    fs.writeFileSync(badFile, "not a pem", "utf8");

    try {
      const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
      const validPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
      const validFile = path.join(tmpDir, "valid.pem");
      fs.writeFileSync(validFile, validPem, "utf8");

      const configs = [
        testConfig(),
        testConfig({
          githubIssues: { enabled: false, appId: null, installationId: 187716338, privateKeyFile: validFile },
        }),
        testConfig({
          githubIssues: { enabled: false, appId: 6002521, installationId: 187716338, privateKeyFile: null },
        }),
        testConfig({
          githubIssues: {
            enabled: false,
            appId: 6002521,
            installationId: 187716338,
            privateKeyFile: path.join(tmpDir, "does-not-exist.pem"),
          },
        }),
        testConfig({
          githubIssues: { enabled: false, appId: 6002521, installationId: 187716338, privateKeyFile: emptyFile },
        }),
        testConfig({
          githubIssues: { enabled: false, appId: 6002521, installationId: 187716338, privateKeyFile: badFile },
        }),
      ];

      for (const cfg of configs) {
        const db = createMockDb();
        const svc = new GithubInstallationRepoSyncService(db.pool, cfg);
        const err = await svc
          .sync({
            orgId: ORG_A,
            projectSlug: "proj-a",
            actorUserId: "user-1",
            actorGithubUserId: 900000001,
            requestId: null,
          })
          .catch((e: unknown) => e);
        expect(err).toBeInstanceOf(ServiceUnavailableException);
        expect((err as ServiceUnavailableException).getResponse()).toEqual({
          statusCode: 503,
          message: "github_app_not_configured",
        });
        expect(db.txLog).toEqual([]);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("requests token with { metadata: 'read' } only, paginates, upserts minimal fields with clearRemoved=true, and writes audit", async () => {
    const db = createMockDb();
    const fakeToken = ["gh", "s_"].join("") + "FakeUnitSyncToken1234";
    const getToken = vi.fn(async () => fakeToken);

    let fetchCount = 0;
    const fakeFetch = vi.fn(async () => {
      fetchCount++;
      if (fetchCount === 1) {
        return new Response(
          JSON.stringify({
            repositories: [
              {
                id: 2002,
                full_name: "example-org/repo-b",
                private: true,
                archived: false,
                default_branch: "main",
                updated_at: "2026-12-10T00:00:00Z",
                description: "SHOULD_NOT_BE_STORED",
                html_url: "https://github.com/example-org/repo-b",
              },
            ],
          }),
          {
            status: 200,
            headers: {
              "content-type": "application/json",
              link: '<https://api.github.com/installation/repositories?per_page=100&page=2>; rel="next"',
            },
          },
        );
      }
      return new Response(
        JSON.stringify({
          repositories: [
            {
              id: 2001,
              full_name: "example-org/repo-a",
              private: false,
              archived: false,
              default_branch: "develop",
              updated_at: "2026-12-11T00:00:00Z",
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const github = new GithubHttpClient({ fetchFn: fakeFetch });
    const client: InstallationRepoSyncClient = {
      installationId: 187716338,
      tokenProvider: { getToken },
      github,
    };

    const svc = new GithubInstallationRepoSyncService(db.pool, testConfig(), undefined, null, client);
    const res = await svc.sync({
      orgId: ORG_A,
      projectSlug: "proj-a",
      actorUserId: "user-1",
      actorGithubUserId: 900000001,
      requestId: "req-1",
    });

    expect(res).toEqual({ seen: 2, upserted: 2 });
    expect(getToken).toHaveBeenCalledTimes(1);
    expect(getToken).toHaveBeenCalledWith(INSTALLATION_REPO_LIST_GITHUB_PERMISSIONS, 187716338);
    expect(INSTALLATION_REPO_LIST_GITHUB_PERMISSIONS).toEqual({ metadata: "read" });
    expect(fetchCount).toBe(2);
    expect(db.txLog).toEqual(["BEGIN", "COMMIT"]);
    expect(db.isReleased()).toBe(true);

    // Ordered by repo id ascending (2001 before 2002) with minimal fields & clearRemoved=true (param[9])
    expect(db.upserts).toHaveLength(2);
    expect(db.upserts[0]).toEqual([
      2001,
      187716338,
      "example-org/repo-a",
      false,
      false,
      "develop",
      null,
      new Date("2026-12-11T00:00:00Z"),
      false,
      true,
    ]);
    expect(db.upserts[1]).toEqual([
      2002,
      187716338,
      "example-org/repo-b",
      true,
      false,
      "main",
      null,
      new Date("2026-12-10T00:00:00Z"),
      false,
      true,
    ]);
    expect(JSON.stringify(db.upserts)).not.toContain("SHOULD_NOT_BE_STORED");
    expect(JSON.stringify(db.upserts)).not.toContain("https://github.com/example-org/repo-b");

    // Audit recorded without token
    expect(db.audits).toHaveLength(1);
    expect(db.audits[0]![0]).toBe(ORG_A);
    expect(db.audits[0]![1]).toBe("user-1");
    expect(db.audits[0]![2]).toBe(900000001);
    expect(db.audits[0]![3]).toBe("github.repos_synced");
    expect(db.audits[0]![4]).toBe("github_installation");
    expect(db.audits[0]![5]).toBe("187716338");
    const meta = JSON.parse(String(db.audits[0]![7]));
    expect(meta).toEqual({ projectSlug: "proj-a", count_seen: 2, count_upserted: 2 });
    expect(JSON.stringify(db.audits)).not.toContain(fakeToken);
  });

  it("maps GitHub API / token errors to 502 github_unavailable and performs zero upserts and rolls back", async () => {
    const db = createMockDb();
    const fakeToken = ["gh", "s_"].join("") + "FakeUnitSecretToken5678";
    const listMock = vi.fn(async (): Promise<GithubApiInstallationRepository[]> => {
      throw new GithubHttpError({
        kind: "server_error",
        status: 502,
        endpoint: "GET /installation/repositories",
        message: "GitHub 502 raw_secret_body",
        secrets: [fakeToken],
      });
    });

    const svc = new GithubInstallationRepoSyncService(db.pool, testConfig(), undefined, null, {
      installationId: 187716338,
      tokenProvider: { getToken: vi.fn(async () => fakeToken) },
      github: { listInstallationRepositories: listMock },
    });

    const err = await svc
      .sync({
        orgId: ORG_A,
        projectSlug: "proj-a",
        actorUserId: "user-1",
        actorGithubUserId: 900000001,
        requestId: null,
      })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(BadGatewayException);
    expect((err as BadGatewayException).getResponse()).toEqual({
      statusCode: 502,
      message: "github_unavailable",
    });
    expect(JSON.stringify((err as BadGatewayException).getResponse())).not.toContain(fakeToken);
    expect(JSON.stringify((err as BadGatewayException).getResponse())).not.toContain("raw_secret_body");
    expect(db.upserts).toHaveLength(0);
    expect(db.audits).toHaveLength(0);
    expect(db.txLog).toEqual(["BEGIN", "ROLLBACK"]);
    expect(db.isReleased()).toBe(true);

    // Also when page 2 fails mid-pagination in GithubHttpClient, zero upserts occur
    const db2 = createMockDb();
    let page = 0;
    const partialFetch = vi.fn(async () => {
      page++;
      if (page === 1) {
        return new Response(
          JSON.stringify({ repositories: [{ id: 1, full_name: "example-org/r1" }] }),
          {
            status: 200,
            headers: {
              "content-type": "application/json",
              link: '<https://api.github.com/installation/repositories?per_page=100&page=2>; rel="next"',
            },
          },
        );
      }
      return new Response(JSON.stringify({ message: "upstream failure" }), {
        status: 503,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const svc2 = new GithubInstallationRepoSyncService(db2.pool, testConfig(), undefined, null, {
      installationId: 187716338,
      tokenProvider: { getToken: vi.fn(async () => fakeToken) },
      github: new GithubHttpClient({ fetchFn: partialFetch }),
    });
    await expect(
      svc2.sync({
        orgId: ORG_A,
        projectSlug: "proj-a",
        actorUserId: "user-1",
        actorGithubUserId: 900000001,
        requestId: null,
      }),
    ).rejects.toBeInstanceOf(BadGatewayException);
    expect(db2.upserts).toHaveLength(0);
    expect(db2.txLog).toEqual(["BEGIN", "ROLLBACK"]);
  });

  it("returns 409 sync_in_progress when advisory lock is busy and 429 sync_cooldown within 30s", async () => {
    const busyDb = createMockDb({ lockAcquired: false });
    const getToken = vi.fn();
    const svcBusy = new GithubInstallationRepoSyncService(busyDb.pool, testConfig(), undefined, null, {
      installationId: 187716338,
      tokenProvider: { getToken },
      github: { listInstallationRepositories: vi.fn() },
    });
    const busyErr = await svcBusy
      .sync({
        orgId: ORG_A,
        projectSlug: "proj-a",
        actorUserId: "user-1",
        actorGithubUserId: 900000001,
        requestId: null,
      })
      .catch((e: unknown) => e);
    expect(busyErr).toBeInstanceOf(ConflictException);
    expect((busyErr as ConflictException).getResponse()).toEqual({
      statusCode: 409,
      message: "sync_in_progress",
    });
    expect(getToken).not.toHaveBeenCalled();
    expect(busyDb.txLog).toEqual(["BEGIN", "ROLLBACK"]);

    const cooldownDb = createMockDb({ lockAcquired: true, cooldownHit: true });
    const svcCooldown = new GithubInstallationRepoSyncService(cooldownDb.pool, testConfig(), undefined, null, {
      installationId: 187716338,
      tokenProvider: { getToken },
      github: { listInstallationRepositories: vi.fn() },
    });
    const cdErr = await svcCooldown
      .sync({
        orgId: ORG_A,
        projectSlug: "proj-a",
        actorUserId: "user-1",
        actorGithubUserId: 900000001,
        requestId: null,
      })
      .catch((e: unknown) => e);
    expect(cdErr).toBeInstanceOf(HttpException);
    expect((cdErr as HttpException).getStatus()).toBe(429);
    expect((cdErr as HttpException).getResponse()).toEqual({
      statusCode: 429,
      message: "sync_cooldown",
    });
    expect(getToken).not.toHaveBeenCalled();
    expect(cooldownDb.txLog).toEqual(["BEGIN", "ROLLBACK"]);
  });

  it("validates slug, strict empty body (400), and cross-org project scope (404) in controller", async () => {
    const db = createMockDb();
    const svc = new GithubInstallationRepoSyncService(db.pool, testConfig(), undefined, null, {
      installationId: 187716338,
      tokenProvider: { getToken: vi.fn(async () => "tok") },
      github: { listInstallationRepositories: vi.fn(async () => []) },
    });
    const ctrl = new ProjectGithubController(db.pool, testConfig(), svc);

    await expect(ctrl.syncLinkableRepos(makeReq(ORG_A), "INVALID SLUG", {})).rejects.toBeInstanceOf(NotFoundException);
    await expect(ctrl.syncLinkableRepos(makeReq(ORG_A), "proj-a", { extra: 1 })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(ctrl.syncLinkableRepos(makeReq(ORG_A), "proj-a", { orgId: ORG_B })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(ctrl.syncLinkableRepos(makeReq(ORG_A), "proj-a", ["x"])).rejects.toBeInstanceOf(BadRequestException);
    await expect(ctrl.syncLinkableRepos(makeReq(ORG_B), "proj-a", {})).rejects.toBeInstanceOf(NotFoundException);

    await expect(ctrl.syncLinkableRepos(makeReq(ORG_A), "proj-a", undefined)).resolves.toEqual({
      seen: 0,
      upserted: 0,
    });
  });
});
