import fs from "node:fs";
import path from "node:path";
import type { INestApplication, LoggerService } from "@nestjs/common";
import { createPool } from "@aidevteam/db";
import {
  RELEASE_POLICY_V1_0_3_FIXTURE,
  RELEASE_POLICY_V1_0_4_FIXTURE,
} from "@aidevteam/contracts";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/bootstrap";
import { loadReleasePolicy } from "../../src/policy/policy-loader";
import { PolicyService } from "../../src/policy/policy.service";
import { testConfig } from "../helpers";

const REPO_POLICY_PATH = path.resolve(__dirname, "../../../../policies/approval-policy.yaml");
const PROPOSAL_V1_0_4_POLICY_PATH = path.resolve(
  __dirname,
  "../../../../policies/proposals/approval-policy-v1.0.4.yaml",
);
const ARCHIVE_V1_0_2_POLICY_PATH = path.resolve(
  __dirname,
  "../../../../policies/archive/approval-policy-v1.0.2.yaml",
);
const ARCHIVE_V1_0_1_POLICY_PATH = path.resolve(
  __dirname,
  "../../../../policies/archive/approval-policy-v1.0.1.yaml",
);

function makeSpyLogger(): { logger: LoggerService; logs: string[]; warns: string[]; errors: string[] } {
  const logs: string[] = [];
  const warns: string[] = [];
  const errors: string[] = [];
  return {
    logs,
    warns,
    errors,
    logger: {
      log: (msg: unknown) => logs.push(String(msg)),
      warn: (msg: unknown) => warns.push(String(msg)),
      error: (msg: unknown) => errors.push(String(msg)),
    },
  };
}

describe("loadReleasePolicy", () => {
  it("loads the real repo policies/approval-policy.yaml (1.0.3) and deep-equals the contracts fixture", () => {
    const res = loadReleasePolicy({ filePath: REPO_POLICY_PATH });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.version).toBe("1.0.3");
      expect(res.policy).toEqual(RELEASE_POLICY_V1_0_3_FIXTURE);
    }
  });

  it("parses policies/proposals/approval-policy-v1.0.4.yaml with 1.0.4 schema if present on disk", (ctx) => {
    if (!fs.existsSync(PROPOSAL_V1_0_4_POLICY_PATH)) {
      ctx.skip("policies/proposals/approval-policy-v1.0.4.yaml is not present on this branch");
      return;
    }
    const res = loadReleasePolicy({ filePath: PROPOSAL_V1_0_4_POLICY_PATH });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.version).toBe("1.0.4");
      expect(res.policy).toEqual(RELEASE_POLICY_V1_0_4_FIXTURE);
    }
  });

  it("rejects the archived v1.0.1 and v1.0.2 policy files with policy_version_unsupported", () => {
    const res101 = loadReleasePolicy({ filePath: ARCHIVE_V1_0_1_POLICY_PATH });
    expect(res101.ok).toBe(false);
    if (!res101.ok) {
      expect(res101.reason).toBe("policy_version_unsupported");
    }

    const res102 = loadReleasePolicy({ filePath: ARCHIVE_V1_0_2_POLICY_PATH });
    expect(res102.ok).toBe(false);
    if (!res102.ok) {
      expect(res102.reason).toBe("policy_version_unsupported");
    }
  });

  it("defaults to path.resolve(process.cwd(), 'policies/approval-policy.yaml') when filePath is omitted", () => {
    const readSpy = vi.fn(() => {
      const err = new Error("ENOENT") as NodeJS.ErrnoException;
      err.code = "ENOENT";
      throw err;
    });
    const res = loadReleasePolicy({ readFile: readSpy });
    expect(readSpy).toHaveBeenCalledWith(
      path.resolve(process.cwd(), "policies/approval-policy.yaml"),
      "utf8",
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("policy_missing");
  });

  it("returns policy_missing when readFile throws ENOENT", () => {
    const res = loadReleasePolicy({
      filePath: "/missing/approval-policy.yaml",
      readFile: () => {
        const err = new Error("no such file") as NodeJS.ErrnoException;
        err.code = "ENOENT";
        throw err;
      },
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("policy_missing");
  });

  it("returns policy_invalid on broken YAML", () => {
    const res = loadReleasePolicy({
      filePath: "/broken/approval-policy.yaml",
      readFile: () => "policy_id: [unclosed",
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("policy_invalid");
  });

  it("returns policy_invalid on YAML with custom tags (e.g. !!js/function) without executing", () => {
    const realYaml = fs.readFileSync(REPO_POLICY_PATH, "utf8");
    const taggedYaml = realYaml.replace(
      "policy_id: ai-dev-team-release-governance",
      'policy_id: !!js/function "() => { throw new Error(\'must not run\'); }"',
    );
    const res = loadReleasePolicy({
      filePath: "/tagged/approval-policy.yaml",
      readFile: () => taggedYaml,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("policy_invalid");
  });

  it("returns policy_invalid on YAML alias bomb exceeding limit", () => {
    const aliasBomb = [
      "a: &a [1, 1, 1, 1, 1]",
      "b: &b [*a, *a, *a, *a, *a]",
      "c: &c [*b, *b, *b, *b, *b]",
      "d: &d [*c, *c, *c, *c, *c]",
      "e: [*d, *d, *d, *d, *d]",
    ].join("\n");
    const res = loadReleasePolicy({
      filePath: "/alias/approval-policy.yaml",
      readFile: () => aliasBomb,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("policy_invalid");
  });

  it("returns policy_invalid when content exceeds 64 KiB", () => {
    const realYaml = fs.readFileSync(REPO_POLICY_PATH, "utf8");
    const oversized = `${realYaml}\n# ${"x".repeat(65 * 1024)}`;
    const res = loadReleasePolicy({
      filePath: "/oversized/approval-policy.yaml",
      readFile: () => oversized,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("policy_invalid");
  });
});

describe("PolicyService", () => {
  const apps: INestApplication[] = [];

  afterEach(async () => {
    while (apps.length > 0) {
      const app = apps.pop();
      if (app) await app.close();
    }
  });

  it("freezes the loaded policy result and logs a single safe line on startup", () => {
    const spy = makeSpyLogger();
    const service = new PolicyService(
      testConfig({ approvalPolicyFile: REPO_POLICY_PATH }),
      (opts) => loadReleasePolicy(opts),
      spy.logger,
    );
    const active = service.getActivePolicy();
    expect(active.ok).toBe(true);
    if (active.ok) {
      expect(active.version).toBe("1.0.3");
      expect(Object.isFrozen(active)).toBe(true);
      expect(Object.isFrozen(active.policy)).toBe(true);
      expect(Object.isFrozen(active.policy.release_train.required_gates)).toBe(true);
    }
    expect(spy.logs).toEqual(["policy_loaded version=1.0.3"]);
    expect(spy.warns).toEqual([]);
    expect(spy.logs[0]).not.toContain(REPO_POLICY_PATH);
  });

  it("does not throw when loader fails, exposes ok=false, and logs policy_unavailable without file content or path", () => {
    const spy = makeSpyLogger();
    const secretFilePath = "/etc/aidevteam/secret-dir/approval-policy.yaml";
    const service = new PolicyService(
      testConfig({ approvalPolicyFile: secretFilePath }),
      () =>
        loadReleasePolicy({
          filePath: secretFilePath,
          readFile: () => "policy_id: secret-content-should-never-appear-in-logs\npolicy_version: 1.0.3",
        }),
      spy.logger,
    );

    const active = service.getActivePolicy();
    expect(active.ok).toBe(false);
    expect(Object.isFrozen(active)).toBe(true);
    if (!active.ok) {
      expect(active.reason).toBe("policy_invalid");
    }

    const allLogs = [...spy.logs, ...spy.warns, ...spy.errors].join("\n");
    expect(allLogs).toContain("policy_unavailable reason=policy_invalid");
    expect(allLogs).not.toContain("secret-content-should-never-appear-in-logs");
    expect(allLogs).not.toContain(secretFilePath);
  });

  it("allows app to boot and preserves /health/ready even when policy is missing", async () => {
    const app = await createApp({
      config: testConfig({ approvalPolicyFile: "/nonexistent/approval-policy.yaml" }),
      pool: createPool("postgres://unused@127.0.0.1:1/unused_test"),
    });
    apps.push(app);
    await app.init();

    const policyService = app.get(PolicyService);
    const active = policyService.getActivePolicy();
    expect(active.ok).toBe(false);
    if (!active.ok) expect(active.reason).toBe("policy_missing");

    await request(app.getHttpServer()).get("/health/live").expect(200);
    await request(app.getHttpServer()).get("/health/ready").expect(503);
  });

  it("loads active policy via AppModule when APPROVAL_POLICY_FILE points to valid policy", async () => {
    const app = await createApp({
      config: testConfig({ approvalPolicyFile: REPO_POLICY_PATH }),
      pool: createPool("postgres://unused@127.0.0.1:1/unused_test"),
    });
    apps.push(app);
    await app.init();

    const active = app.get(PolicyService).getActivePolicy();
    expect(active.ok).toBe(true);
    if (active.ok) expect(active.version).toBe("1.0.3");
  });

  it("fails closed and logs policy_unavailable when APPROVAL_POLICY_FILE points to archived v1.0.1 or v1.0.2 policy", async () => {
    const spy = makeSpyLogger();
    const service102 = new PolicyService(
      testConfig({ approvalPolicyFile: ARCHIVE_V1_0_2_POLICY_PATH }),
      (opts) => loadReleasePolicy(opts),
      spy.logger,
    );
    expect(service102.getActivePolicy()).toMatchObject({
      ok: false,
      reason: "policy_version_unsupported",
    });
    expect(spy.warns).toEqual(["policy_unavailable reason=policy_version_unsupported"]);

    for (const archivedPath of [ARCHIVE_V1_0_1_POLICY_PATH, ARCHIVE_V1_0_2_POLICY_PATH]) {
      const app = await createApp({
        config: testConfig({ approvalPolicyFile: archivedPath }),
        pool: createPool("postgres://unused@127.0.0.1:1/unused_test"),
      });
      apps.push(app);
      await app.init();

      const active = app.get(PolicyService).getActivePolicy();
      expect(active.ok).toBe(false);
      if (!active.ok) expect(active.reason).toBe("policy_version_unsupported");
    }
  });
});
