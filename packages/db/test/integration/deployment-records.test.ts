import {
  computeReleaseManifestDigest,
  RELEASE_POLICY_V1_0_4_FIXTURE,
  type ReleaseManifestV1,
} from "@aidevteam/contracts";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import {
  attachReleaseTrainManifest,
  audit,
  checkReleaseGate,
  createOrg,
  createReleaseManifest,
  openReleaseTrain,
  tx,
} from "../../src/admin";
import { addToAllowlist } from "../../src/allowlist";
import {
  findCurrentDeployment,
  listDeployments,
  recordDeployment,
  withdrawDeployment,
  type DeploymentRecordArgs,
} from "../../src/deployment-records";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { resetSchema, tableNames, testPool } from "./helpers";

/** DEPLOY-REC-1: migration, CLI and "newest record wins" rules. Fake data only. */
const OWNER = 900000091;
const RUN = "47461651901";
const ORG = "org-rec-a";
const PROJ = "proj-rec";
const image = (name: string, c: string) => `ghcr.io/example-org/aidevteam-${name}@sha256:${c.repeat(64)}`;

interface Release {
  args: DeploymentRecordArgs;
  manifestId: string;
}

describe("Deployment records (DEPLOY-REC-1)", { timeout: 120_000 }, () => {
  const pool: Pool = testPool();
  const target = loadMigrations().find((m) => m.name === "deployment_records");
  if (!target) throw new Error("deployment_records migration not found");
  const tmp = mkdtempSync(path.join(tmpdir(), "deploy-rec-"));
  const policyPath = path.join(tmp, "policy.yaml");
  let orgId = "";
  let projectId = "";
  let v1: Release;
  let v2: Release;
  let comment = 900000900;

  async function release(version: string, c: string, orgSlug = ORG): Promise<Release> {
    const manifest: ReleaseManifestV1 = {
      manifest_version: 1,
      project_slug: PROJ,
      release_version: version,
      kind: "release_train",
      target_sha: c.repeat(40),
      images: [
        { name: "api", ref: image("api", c) },
        { name: "web", ref: image("web", c) },
      ],
      pipeline_runs: [{ workflow: "ci", run_id: RUN }],
      pull_requests: [601],
      migrations: [],
      rollback_plan: "Roll back image digests.",
      policy_version: "1.0.4",
    };
    const created = await createReleaseManifest(pool, orgSlug, PROJ, manifest, OWNER);
    comment += 1;
    const receipt = await pool.query<{ id: string }>(
      `INSERT INTO release_approvals (org_id, project_id, manifest_id, environment, decision, target_sha,
         release_manifest_digest, pipeline_run_id, approver_github_user_id, source_comment_id, source_repo_id,
         source_comment_url, decided_at)
       SELECT org_id, project_id, id, 'production', 'approved', target_sha, digest, $2, $3, $4, 7001, $5, now()
         FROM release_manifests WHERE id = $1 RETURNING id`,
      [created.id, RUN, OWNER, comment, `https://github.com/example-org/example-repo/pull/601#issuecomment-${comment}`],
    );
    return {
      manifestId: created.id,
      args: {
        orgSlug,
        projectSlug: PROJ,
        manifestDigest: computeReleaseManifestDigest(manifest),
        targetSha: manifest.target_sha,
        pipelineRunId: RUN,
        apiImage: image("api", c),
        webImage: image("web", c),
        receiptId: receipt.rows[0]!.id,
        publicSmoke: "passed",
      },
    };
  }

  /** The audit event `release gate` writes; test 1 checks the real command produces a usable one. */
  const gatePass = (r: Release, over: Record<string, unknown> = {}) =>
    tx(pool, (c) =>
      audit(c, "release.deploy_gate_checked", orgId, "release_manifest", r.manifestId, {
        digest: r.args.manifestDigest,
        target_sha: r.args.targetSha,
        pipeline_run_id: r.args.pipelineRunId,
        images: { api: r.args.apiImage, web: r.args.webImage },
        ok: true,
        receipt_id: r.args.receiptId,
        reasons: [],
        ...over,
      }),
    );
  const deploy = async (r: Release) => {
    await gatePass(r);
    return recordDeployment(pool, r.args);
  };
  const current = async () => (await findCurrentDeployment(pool, orgId, projectId))?.releaseVersion ?? null;
  const count = async () => (await pool.query("SELECT 1 FROM deployment_records")).rowCount;
  const audits = async (action: string) =>
    (
      await pool.query<{ metadata: Record<string, unknown> }>(
        "SELECT metadata FROM audit_events WHERE action = $1 ORDER BY id",
        [action],
      )
    ).rows.map((r) => r.metadata);
  const cli = (...args: string[]) =>
    spawnSync(
      process.execPath,
      [path.resolve(__dirname, "../../dist/admin-cli.js"), "release", "deployment", ...args],
      { env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL }, encoding: "utf8" },
    );
  const cliArgs = (a: DeploymentRecordArgs) => [
    "record", a.orgSlug, a.projectSlug, a.manifestDigest, a.targetSha, a.pipelineRunId, a.apiImage, a.webImage,
    a.receiptId, "--health", "passed", "--smoke", "passed", "--public-smoke", a.publicSmoke,
  ];

  beforeAll(async () => {
    const policy = structuredClone(RELEASE_POLICY_V1_0_4_FIXTURE) as unknown as Record<string, Record<string, unknown>>;
    policy.owner_decision!.github_owner_user_id = OWNER;
    policy.owner_decision!.github_owner_username = "test-user-01";
    policy.approval_channel!.allowed_approver_user_ids = [OWNER];
    policy.release_train!.execution_windows_local = ["00:00", "14:00"];
    writeFileSync(policyPath, stringify(policy), "utf8");

    await resetSchema(pool);
    await migrateUp(pool);
    orgId = await createOrg(pool, ORG, "Org Rec A");
    const orgB = await createOrg(pool, "org-rec-b", "Org Rec B");
    for (const o of [orgB, orgId]) {
      projectId = (
        await pool.query<{ id: string }>(
          "INSERT INTO projects (org_id, slug, name) VALUES ($1, $2, 'P') RETURNING id",
          [o, PROJ],
        )
      ).rows[0]!.id;
    }
    await addToAllowlist(pool, OWNER, "fake-owner");
    v1 = await release("1.0.0", "a");
    v2 = await release("1.1.0", "b");
  });

  beforeEach(async () => {
    // Append-only by trigger; only a test may bypass it.
    await pool.query("ALTER TABLE deployment_records DISABLE TRIGGER USER");
    await pool.query("DELETE FROM deployment_records");
    await pool.query("ALTER TABLE deployment_records ENABLE TRIGGER USER");
    await pool.query("ALTER TABLE audit_events DISABLE TRIGGER USER");
    await pool.query("DELETE FROM audit_events");
    await pool.query("ALTER TABLE audit_events ENABLE TRIGGER USER");
  });

  afterAll(async () => {
    rmSync(tmp, { recursive: true, force: true });
    await pool.end();
  });

  it("records what the real gate command passed, once per gate pass, with an audit event", async () => {
    const train = await openReleaseTrain(pool, {
      orgSlug: ORG, projectSlug: PROJ, githubUserId: OWNER, window: "00:00", policyFilePath: policyPath,
    });
    if (train.status !== "opened") throw new Error("expected train opened");
    await attachReleaseTrainManifest(pool, {
      orgSlug: ORG, projectSlug: PROJ, trainDate: train.trainDate, trainWindow: "00:00",
      manifestDigest: v1.args.manifestDigest, githubUserId: OWNER, policyFilePath: policyPath,
    });
    const gate = await checkReleaseGate(pool, { ...v1.args, policyFilePath: policyPath });
    expect(gate).toMatchObject({ status: "checked", result: { ok: true, receiptId: v1.args.receiptId } });

    const first = cli(...cliArgs(v1.args));
    expect(first.stderr).toBe("");
    expect(first.stdout).toMatch(/^deployment=recorded id=[0-9a-f-]{36} gate_check=\d+\n$/);
    expect(first.status).toBe(0);
    const retry = cli(...cliArgs(v1.args));
    expect(retry.stdout).toBe(first.stdout.replace("=recorded", "=already_recorded"));
    expect(retry.status).toBe(0);

    expect(await count()).toBe(1);
    expect(await audits("release.deployment_recorded")).toEqual([
      expect.objectContaining({
        digest: v1.args.manifestDigest,
        receipt_id: v1.args.receiptId,
        images: { api: v1.args.apiImage, web: v1.args.webImage },
        public_smoke: "passed",
      }),
    ]);
    const list = cli("list", ORG, PROJ);
    expect(list.status).toBe(0);
    expect(list.stdout).toContain(`current=true version=1.0.0 digest=${v1.args.manifestDigest}`);
    expect(list.stdout).toContain("/pull/601#issuecomment-");
    expect(cli("list", "org-rec-b", PROJ).stdout).toBe("");
  });

  it("keeps one row when the same recording runs concurrently", async () => {
    await gatePass(v1);
    const results = await Promise.all([1, 2, 3].map(() => recordDeployment(pool, v1.args)));
    expect(results.map((r) => r.status).sort()).toEqual(["already_recorded", "already_recorded", "recorded"]);
    expect(await count()).toBe(1);
  });

  it("refuses values that differ from the manifest or the receipt and audits the refusal", async () => {
    await gatePass(v1);
    const cases: Array<[Partial<DeploymentRecordArgs>, string]> = [
      [{ targetSha: "c".repeat(40) }, "target_sha_mismatch"],
      [{ apiImage: v2.args.apiImage }, "image_mismatch"],
      [{ webImage: v2.args.webImage }, "image_mismatch"],
      [{ pipelineRunId: "1" }, "pipeline_run_not_in_manifest"],
      [{ receiptId: v2.args.receiptId }, "receipt_mismatch"],
      [{ receiptId: "00000000-0000-4000-8000-000000000001" }, "receipt_mismatch"],
    ];
    for (const [over, reason] of cases) {
      expect(await recordDeployment(pool, { ...v1.args, ...over }), reason).toEqual({
        status: "refused",
        reasons: [reason],
      });
    }
    expect(await count()).toBe(0);
    expect((await audits("release.deployment_record_refused")).map((m) => m.reasons)).toEqual(
      cases.map(([, reason]) => [reason]),
    );
    const res = cli(...cliArgs({ ...v1.args, targetSha: "c".repeat(40) }));
    expect([res.status, res.stdout]).toEqual([1, "deployment=refused reasons=target_sha_mismatch\n"]);
  });

  it("needs a passed gate check for the same values, not just an approval", async () => {
    const refused = { status: "refused", reasons: ["gate_pass_not_found"] };
    expect(await recordDeployment(pool, v1.args)).toEqual(refused);
    await gatePass(v1, { ok: false, receipt_id: null });
    await gatePass(v1, { receipt_id: v2.args.receiptId });
    await gatePass(v1, { images: { api: v1.args.apiImage, web: v2.args.webImage } });
    expect(await recordDeployment(pool, v1.args)).toEqual(refused);
    expect(await count()).toBe(0);
  });

  it("lets only the newest deployment be current and accepts a re-deployment with its own gate pass", async () => {
    await deploy(v1);
    expect(await current()).toBe("1.0.0");
    await deploy(v2);
    expect(await current()).toBe("1.1.0");
    // A late retry of the older release must not bring its claim back.
    expect((await recordDeployment(pool, v1.args)).status).toBe("already_recorded");
    expect(await current()).toBe("1.1.0");
    expect((await deploy(v1)).status).toBe("recorded");
    expect(await current()).toBe("1.0.0");
    expect((await listDeployments(pool, ORG, PROJ)).map((l) => /current=(\w+)/.exec(l)![1])).toEqual([
      "true", "false", "false",
    ]);
  });

  it("claims nothing after another release passed the gate without a record", async () => {
    await deploy(v1);
    await gatePass(v2, { ok: false });
    expect(await current()).toBe("1.0.0");
    await gatePass(v2);
    expect(await current()).toBeNull();
    // The unrecorded newer release also blocks a first, late recording of the older one.
    await gatePass(v1);
    await gatePass(v2);
    expect(await recordDeployment(pool, v1.args)).toEqual({ status: "refused", reasons: ["superseded"] });
    expect((await recordDeployment(pool, v2.args)).status).toBe("recorded");
    expect(await current()).toBe("1.1.0");
  });

  it("withdraws the claim after a manual rollback and never restores the older one", async () => {
    await deploy(v1);
    await deploy(v2);
    const res = cli("withdraw", ORG, PROJ, "rollback", String(OWNER));
    expect(res.stdout).toMatch(/^deployment=withdrawn id=[0-9a-f-]{36}\n$/);
    expect(await current()).toBeNull();
    expect(await audits("release.deployment_withdrawn")).toEqual([{ source: "cli", reason: "rollback" }]);
    expect((await listDeployments(pool, ORG, PROJ))[0]).toContain("kind=withdrawn reason=rollback by=900000091");

    await deploy(v1);
    expect(await current()).toBe("1.0.0");
    // Withdrawn before the recording was retried: the retry comes too late.
    await gatePass(v2);
    await withdrawDeployment(pool, { orgSlug: ORG, projectSlug: PROJ, reason: "rollback", githubUserId: String(OWNER) });
    expect(await recordDeployment(pool, v2.args)).toEqual({ status: "refused", reasons: ["superseded"] });
  });

  it("uses exit code 2 for bad arguments and unknown targets, 3 when the database cannot be written", async () => {
    const good = cliArgs(v1.args);
    const replace = (from: string, to: string) => good.map((a) => (a === from ? to : a));
    const usage: string[][] = [
      [],
      good.slice(0, -2),
      replace("--smoke", "--other"),
      [...good, "extra"],
      good.map((a, i) => (good[i - 1] === "--health" ? "failed" : a)),
      good.map((a, i) => (good[i - 1] === "--smoke" ? "skipped" : a)),
      replace(v1.args.receiptId, "not-a-uuid"),
      replace(v1.args.apiImage, "ghcr.io/example-org/aidevteam-api:latest"),
      replace(ORG, "org-rec-b"),
      replace(PROJ, "missing-project"),
      ["list", ORG],
      ["withdraw", ORG, PROJ, "because", String(OWNER)],
      ["withdraw", ORG, PROJ, "rollback", "900000099"],
      ["withdraw", ORG, PROJ, "rollback", "not-a-number"],
    ];
    for (const args of usage) expect(cli(...args).status, args.join(" ")).toBe(2);
    expect(await count()).toBe(0);

    await pool.query("ALTER TABLE deployment_records RENAME TO deployment_records_x");
    try {
      await gatePass(v1);
      const res = cli(...good);
      expect(res.status).toBe(3);
      expect(res.stderr).toContain("deployment=error");
      expect(res.stderr).not.toContain("postgres://");
    } finally {
      await pool.query("ALTER TABLE deployment_records_x RENAME TO deployment_records");
    }
  });

  it("is append-only and rejects incomplete or cross-project rows", async () => {
    await deploy(v1);
    for (const sql of [
      "UPDATE deployment_records SET kind = 'withdrawn'",
      "DELETE FROM deployment_records",
      "TRUNCATE deployment_records CASCADE",
    ]) {
      await expect(pool.query(sql), sql).rejects.toThrow(/append-only/);
    }
    await expect(
      pool.query("INSERT INTO deployment_records (org_id, project_id, kind) VALUES ($1, $2, 'deployed')", [orgId, projectId]),
    ).rejects.toThrow(/kind_fields/);
    await expect(
      pool.query("INSERT INTO deployment_records (org_id, project_id, kind) VALUES ($1, $2, 'withdrawn')", [orgId, projectId]),
    ).rejects.toThrow(/kind_fields/);
    await expect(
      pool.query(
        `INSERT INTO deployment_records (org_id, project_id, kind, withdrawn_reason, actor_github_user_id)
         SELECT id, $1, 'withdrawn', 'other', 1 FROM orgs WHERE slug = 'org-rec-b'`,
        [projectId],
      ),
    ).rejects.toThrow(/project_same_org/);

    // Same row, but with a receipt of another project.
    const b = await release("1.0.0", "a", "org-rec-b");
    await gatePass(v1);
    await expect(
      pool.query(
        `INSERT INTO deployment_records (org_id, project_id, kind, release_manifest_digest, target_sha, api_image,
           web_image, pipeline_run_id, approval_receipt_id, gate_check_id, health_outcome, smoke_outcome,
           public_smoke_outcome, deployed_at)
         SELECT org_id, project_id, kind, release_manifest_digest, target_sha, api_image, web_image, pipeline_run_id,
                $1, (SELECT max(id) FROM audit_events), 'passed', 'passed', 'passed', now()
           FROM deployment_records LIMIT 1`,
        [b.args.receiptId],
      ),
    ).rejects.toThrow(/receipt_same_project/);
  });

  // Last: rebuilds the schema.
  it("applies up → down → up with existing approvals and leaves nothing behind", async () => {
    // Later migrations are rolled back first, so this test does not depend on 0067 being the newest one.
    const versions = loadMigrations().map((m) => m.version);
    const fromTarget = versions.slice(versions.indexOf(target.version));
    const leftovers = async () =>
      (
        await pool.query(
          `SELECT 1 FROM pg_class WHERE relname IN ('audit_events_deploy_gate_idx', 'release_approvals_id_project_org_unique')`,
        )
      ).rowCount;
    expect(await migrateDown(pool, fromTarget.length)).toEqual([...fromTarget].reverse());
    expect(await tableNames(pool)).not.toContain("deployment_records");
    expect(await leftovers()).toBe(0);
    expect(await migrateUp(pool)).toEqual(fromTarget);
    expect(await tableNames(pool)).toContain("deployment_records");
    expect(await leftovers()).toBe(2);
    expect((await deploy(v1)).status).toBe("recorded");
  });
});
