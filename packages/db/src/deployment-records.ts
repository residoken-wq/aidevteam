import { parseReleaseManifest } from "@aidevteam/contracts";
import type { Pool, PoolClient } from "pg";
import {
  audit,
  CliUsageError,
  tx,
  validateReleaseGateArgs,
  verifyCanonicalManifest,
  type ValidatedReleaseGateArgs,
} from "./admin";
import { parseGithubUserId } from "./allowlist";

/**
 * Deployment records (DEPLOY-REC-1). deploy/release.sh writes one after deploy.sh's health check and smoke.sh passed.
 *
 * A record proves that the gate passed for exactly these values and that someone holding DATABASE_URL then
 * ran this command. It does not prove that containers run: the health and smoke outcomes are the caller's
 * statement, and a person with database access can type the command too.
 */

export const PUBLIC_SMOKE_OUTCOMES = ["passed", "skipped", "not_configured"] as const;
export type PublicSmokeOutcome = (typeof PUBLIC_SMOKE_OUTCOMES)[number];
export const WITHDRAW_REASONS = ["rollback", "manual_release", "other"] as const;
export type WithdrawReason = (typeof WITHDRAW_REASONS)[number];

export const DEPLOYMENT_RECORD_USAGE =
  "usage: admin-cli.js release deployment record <org_slug> <project_slug> <manifest_digest> <target_sha> <pipeline_run_id> <api_image> <web_image> <receipt_id> --health passed --smoke passed --public-smoke passed|skipped|not_configured";
export const DEPLOYMENT_LIST_USAGE =
  "usage: admin-cli.js release deployment list <org_slug> <project_slug>";
export const DEPLOYMENT_WITHDRAW_USAGE =
  "usage: admin-cli.js release deployment withdraw <org_slug> <project_slug> rollback|manual_release|other <github_user_id>";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Db = Pool | PoolClient;

export interface DeploymentRecordArgs extends ValidatedReleaseGateArgs {
  receiptId: string;
  publicSmoke: PublicSmokeOutcome;
}

export type DeploymentRecordRefusal =
  | "target_sha_mismatch"
  | "image_mismatch"
  | "pipeline_run_not_in_manifest"
  | "receipt_mismatch"
  | "gate_pass_not_found"
  | "superseded";

export type RecordDeploymentOutcome =
  | { readonly status: "recorded" | "already_recorded"; readonly id: string; readonly gateCheckId: string }
  | { readonly status: "refused"; readonly reasons: readonly DeploymentRecordRefusal[] };

/** Only successful outcomes are accepted: a deployment that failed its checks is never recorded. */
export function parseDeploymentRecordArgs(tokens: readonly string[]): DeploymentRecordArgs {
  const positional: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if (!tok.startsWith("-")) {
      positional.push(tok);
      continue;
    }
    const value = tokens[++i];
    if (!["--health", "--smoke", "--public-smoke"].includes(tok) || value === undefined || flags.has(tok)) {
      throw new CliUsageError(DEPLOYMENT_RECORD_USAGE);
    }
    flags.set(tok, value);
  }
  const publicSmoke = PUBLIC_SMOKE_OUTCOMES.find((o) => o === flags.get("--public-smoke"));
  if (
    positional.length !== 8 ||
    flags.get("--health") !== "passed" ||
    flags.get("--smoke") !== "passed" ||
    publicSmoke === undefined
  ) {
    throw new CliUsageError(DEPLOYMENT_RECORD_USAGE);
  }
  const receiptId = positional[7]!;
  if (!UUID_RE.test(receiptId)) throw new CliUsageError("invalid receipt_id; expected a lowercase UUID");
  return {
    ...validateReleaseGateArgs({
      orgSlug: positional[0]!,
      projectSlug: positional[1]!,
      manifestDigest: positional[2]!,
      targetSha: positional[3]!,
      pipelineRunId: positional[4]!,
      apiImage: positional[5]!,
      webImage: positional[6]!,
    }),
    receiptId,
    publicSmoke,
  };
}

async function resolveProject(
  db: Db,
  orgSlug: string,
  projectSlug: string,
  lock: boolean,
): Promise<{ orgId: string; projectId: string }> {
  // The lock serialises writers of one project, so "newest record" cannot change under them.
  const r = await db.query<{ org_id: string; id: string }>(
    `SELECT p.org_id, p.id
       FROM projects p JOIN orgs o ON o.id = p.org_id
      WHERE o.slug = $1 AND p.slug = $2 AND o.archived_at IS NULL AND p.archived_at IS NULL
      ${lock ? "FOR NO KEY UPDATE OF p" : ""}`,
    [orgSlug, projectSlug],
  );
  if (!r.rows[0]) throw new CliUsageError("project not found in org");
  return { orgId: r.rows[0].org_id, projectId: r.rows[0].id };
}

/**
 * SQL: did the gate pass for another manifest of the project after gate check `afterId`? Then that other
 * release may have been deployed without a record (recording failed, or it was rolled back): unknown state.
 */
const otherReleasePassedGate = (projectId: string, digest: string, afterId: string) => `EXISTS (
  SELECT 1
    FROM release_manifests om
    JOIN audit_events oa
      ON oa.action = 'release.deploy_gate_checked' AND oa.target_id = om.id::text
     AND oa.org_id = om.org_id AND oa.metadata @> '{"ok": true}'::jsonb
   WHERE om.project_id = ${projectId} AND om.digest <> ${digest} AND oa.id > ${afterId})`;

export async function recordDeployment(
  pool: Pool,
  args: DeploymentRecordArgs,
): Promise<RecordDeploymentOutcome> {
  return tx(pool, async (c) => {
    const { orgId, projectId } = await resolveProject(c, args.orgSlug, args.projectSlug, true);
    const manifestRes = await c.query<{ id: string; canonical_json: string }>(
      "SELECT id, canonical_json FROM release_manifests WHERE org_id = $1 AND project_id = $2 AND digest = $3",
      [orgId, projectId, args.manifestDigest],
    );
    const row = manifestRes.rows[0];
    if (!row) throw new CliUsageError("release manifest not found");
    if (!verifyCanonicalManifest(row.canonical_json, args.manifestDigest)) {
      throw new Error("stored release manifest failed canonical digest verification");
    }
    const parsed = parseReleaseManifest(JSON.parse(row.canonical_json));
    if (!parsed.ok) throw new Error("stored release manifest failed schema validation");
    const manifest = parsed.manifest;

    const values = {
      digest: args.manifestDigest,
      target_sha: args.targetSha,
      pipeline_run_id: args.pipelineRunId,
      images: { api: args.apiImage, web: args.webImage },
      receipt_id: args.receiptId,
    };
    const refuse = async (reasons: DeploymentRecordRefusal[]): Promise<RecordDeploymentOutcome> => {
      await audit(c, "release.deployment_record_refused", orgId, "release_manifest", row.id, { ...values, reasons });
      return { status: "refused", reasons };
    };

    const reasons: DeploymentRecordRefusal[] = [];
    if (manifest.target_sha !== args.targetSha) reasons.push("target_sha_mismatch");
    const expectedImages: Record<string, string> = values.images;
    if (
      manifest.images.length !== 2 ||
      new Set(manifest.images.map((i) => i.name)).size !== 2 ||
      manifest.images.some((i) => expectedImages[i.name] !== i.ref)
    ) {
      reasons.push("image_mismatch");
    }
    if (!manifest.pipeline_runs.some((r) => r.run_id === args.pipelineRunId)) {
      reasons.push("pipeline_run_not_in_manifest");
    }
    if (reasons.length > 0) return refuse(reasons);

    const receipt = await c.query(
      `SELECT 1 FROM release_approvals
        WHERE id = $1 AND org_id = $2 AND project_id = $3 AND manifest_id = $4
          AND environment = 'production' AND decision = 'approved'
          AND release_manifest_digest = $5 AND target_sha = $6 AND pipeline_run_id = $7`,
      [args.receiptId, orgId, projectId, row.id, args.manifestDigest, args.targetSha, args.pipelineRunId],
    );
    if (receipt.rowCount === 0) return refuse(["receipt_mismatch"]);

    // The receipt is the Owner's approval. The proof that the gate passed is its append-only audit event.
    const gate = await c.query<{ id: string }>(
      `SELECT id::text FROM audit_events
        WHERE action = 'release.deploy_gate_checked' AND org_id = $1
          AND target_type = 'release_manifest' AND target_id = $2
          AND metadata @> $3::jsonb
        ORDER BY id DESC LIMIT 1`,
      [orgId, row.id, JSON.stringify({ ...values, ok: true })],
    );
    const gateCheckId = gate.rows[0]?.id;
    if (gateCheckId === undefined) return refuse(["gate_pass_not_found"]);

    const existing = await c.query<{ id: string }>(
      "SELECT id FROM deployment_records WHERE gate_check_id = $1",
      [gateCheckId],
    );
    if (existing.rows[0]) return { status: "already_recorded", id: existing.rows[0].id, gateCheckId };

    // A late retry must not make an older release look newest.
    const superseded = await c.query<{ superseded: boolean }>(
      `SELECT ${otherReleasePassedGate("$1", "$2", "$3::bigint")}
           OR EXISTS (
             SELECT 1 FROM deployment_records d
              WHERE d.org_id = $4 AND d.project_id = $1
                AND (d.gate_check_id > $3::bigint
                     OR (d.kind = 'withdrawn'
                         AND d.recorded_at >= (SELECT occurred_at FROM audit_events WHERE id = $3::bigint)))
           ) AS superseded`,
      [projectId, args.manifestDigest, gateCheckId, orgId],
    );
    if (superseded.rows[0]!.superseded) return refuse(["superseded"]);

    const inserted = await c.query<{ id: string }>(
      `INSERT INTO deployment_records (
         org_id, project_id, kind, release_manifest_digest, target_sha, api_image, web_image, pipeline_run_id,
         approval_receipt_id, gate_check_id, health_outcome, smoke_outcome, public_smoke_outcome, deployed_at)
       VALUES ($1, $2, 'deployed', $3, $4, $5, $6, $7, $8, $9, 'passed', 'passed', $10, now())
       RETURNING id`,
      [
        orgId, projectId, args.manifestDigest, args.targetSha, args.apiImage, args.webImage, args.pipelineRunId,
        args.receiptId, gateCheckId, args.publicSmoke,
      ],
    );
    const id = inserted.rows[0]!.id;
    await audit(c, "release.deployment_recorded", orgId, "deployment_record", id, {
      ...values,
      gate_check_id: gateCheckId,
      health: "passed",
      smoke: "passed",
      public_smoke: args.publicSmoke,
    });
    return { status: "recorded", id, gateCheckId };
  });
}

/** Append a row saying "the last recorded release may no longer be what runs". It never restores an older claim. */
export async function withdrawDeployment(
  pool: Pool,
  input: { orgSlug: string; projectSlug: string; reason: string; githubUserId: string },
): Promise<{ id: string }> {
  const reason = WITHDRAW_REASONS.find((r) => r === input.reason);
  if (reason === undefined) throw new CliUsageError(DEPLOYMENT_WITHDRAW_USAGE);
  let actor: number;
  try {
    actor = parseGithubUserId(input.githubUserId);
  } catch (err) {
    throw new CliUsageError(err instanceof Error ? err.message : DEPLOYMENT_WITHDRAW_USAGE);
  }
  return tx(pool, async (c) => {
    const { orgId, projectId } = await resolveProject(c, input.orgSlug, input.projectSlug, true);
    const allowed = await c.query("SELECT 1 FROM user_allowlist WHERE github_user_id = $1", [actor]);
    if (allowed.rowCount === 0) throw new CliUsageError("user is not on the sign-in allowlist; add them first");
    const inserted = await c.query<{ id: string }>(
      `INSERT INTO deployment_records (org_id, project_id, kind, withdrawn_reason, actor_github_user_id)
       VALUES ($1, $2, 'withdrawn', $3, $4) RETURNING id`,
      [orgId, projectId, reason, actor],
    );
    const id = inserted.rows[0]!.id;
    await audit(c, "release.deployment_withdrawn", orgId, "deployment_record", id, { reason }, actor);
    return { id };
  });
}

export interface CurrentDeployment {
  recordId: string;
  releaseVersion: string;
  targetSha: string;
  releaseManifestDigest: string;
  health: string;
  smoke: string;
  publicSmoke: PublicSmokeOutcome;
}

/**
 * The release the records say is live, or null. Only the newest row counts, and only while no other release
 * passed the gate after it.
 */
export async function findCurrentDeployment(
  db: Db,
  orgId: string,
  projectId: string,
): Promise<CurrentDeployment | null> {
  const r = await db.query<{
    id: string;
    release_version: string;
    target_sha: string;
    release_manifest_digest: string;
    health_outcome: string;
    smoke_outcome: string;
    public_smoke_outcome: PublicSmokeOutcome;
  }>(
    `SELECT d.id, m.release_version, d.target_sha, d.release_manifest_digest,
            d.health_outcome, d.smoke_outcome, d.public_smoke_outcome
       FROM (SELECT * FROM deployment_records
              WHERE org_id = $1 AND project_id = $2 ORDER BY seq DESC LIMIT 1) d
       JOIN release_manifests m
         ON m.org_id = d.org_id AND m.project_id = d.project_id AND m.digest = d.release_manifest_digest
      WHERE d.kind = 'deployed'
        AND NOT ${otherReleasePassedGate("d.project_id", "d.release_manifest_digest", "d.gate_check_id")}`,
    [orgId, projectId],
  );
  const row = r.rows[0];
  if (!row) return null;
  return {
    recordId: row.id,
    releaseVersion: row.release_version,
    targetSha: row.target_sha,
    releaseManifestDigest: row.release_manifest_digest,
    health: row.health_outcome,
    smoke: row.smoke_outcome,
    publicSmoke: row.public_smoke_outcome,
  };
}

/** Newest first, one line per record. Read-only. */
export async function listDeployments(pool: Pool, orgSlug: string, projectSlug: string): Promise<string[]> {
  const { orgId, projectId } = await resolveProject(pool, orgSlug, projectSlug, false);
  const current = await findCurrentDeployment(pool, orgId, projectId);
  const r = await pool.query<{ id: string; kind: string; recorded_at: Date; [column: string]: unknown }>(
    `SELECT d.id, d.kind, m.release_version, d.release_manifest_digest, d.target_sha, d.api_image, d.web_image,
            d.pipeline_run_id, d.approval_receipt_id, a.source_comment_url, d.gate_check_id::text, d.health_outcome,
            d.smoke_outcome, d.public_smoke_outcome, d.withdrawn_reason, d.actor_github_user_id::text, d.recorded_at
       FROM deployment_records d
       LEFT JOIN release_manifests m ON m.project_id = d.project_id AND m.digest = d.release_manifest_digest
       LEFT JOIN release_approvals a ON a.id = d.approval_receipt_id
      WHERE d.org_id = $1 AND d.project_id = $2
      ORDER BY d.seq DESC`,
    [orgId, projectId],
  );
  return r.rows.map((d) => {
    const at = d.recorded_at.toISOString();
    return d.kind === "withdrawn"
      ? `id=${d.id} kind=withdrawn reason=${d.withdrawn_reason} by=${d.actor_github_user_id} recorded_at=${at}`
      : `id=${d.id} kind=deployed current=${d.id === current?.recordId} version=${d.release_version} digest=${d.release_manifest_digest} target_sha=${d.target_sha} api_image=${d.api_image} web_image=${d.web_image} pipeline_run_id=${d.pipeline_run_id} receipt=${d.approval_receipt_id} approval=${d.source_comment_url} gate_check=${d.gate_check_id} health=${d.health_outcome} smoke=${d.smoke_outcome} public_smoke=${d.public_smoke_outcome} deployed_at=${at}`;
  });
}

/** Exit 0 recorded (or already) / 1 refused / 2 usage or unknown project/manifest / 3 could not write. */
export async function runReleaseDeployment(
  tokens: readonly string[],
  io: { openPool: () => Pool; write: (text: string) => void; writeError: (text: string) => void },
): Promise<number> {
  const [cmd, ...rest] = tokens;
  let pool: Pool | undefined;
  try {
    if (cmd === "record") {
      const args = parseDeploymentRecordArgs(rest);
      pool = io.openPool();
      const res = await recordDeployment(pool, args);
      if (res.status === "refused") {
        io.write(`deployment=refused reasons=${res.reasons.join(",")}\n`);
        return 1;
      }
      io.write(`deployment=${res.status} id=${res.id} gate_check=${res.gateCheckId}\n`);
      return 0;
    }
    if (cmd === "withdraw") {
      if (rest.length !== 4) throw new CliUsageError(DEPLOYMENT_WITHDRAW_USAGE);
      pool = io.openPool();
      const res = await withdrawDeployment(pool, {
        orgSlug: rest[0]!,
        projectSlug: rest[1]!,
        reason: rest[2]!,
        githubUserId: rest[3]!,
      });
      io.write(`deployment=withdrawn id=${res.id}\n`);
      return 0;
    }
    if (cmd === "list") {
      if (rest.length !== 2) throw new CliUsageError(DEPLOYMENT_LIST_USAGE);
      pool = io.openPool();
      for (const line of await listDeployments(pool, rest[0]!, rest[1]!)) io.write(`${line}\n`);
      return 0;
    }
    throw new CliUsageError(`${DEPLOYMENT_RECORD_USAGE}\n${DEPLOYMENT_LIST_USAGE}\n${DEPLOYMENT_WITHDRAW_USAGE}`);
  } catch (err) {
    if (err instanceof CliUsageError) throw err;
    io.writeError(`deployment=error ${err instanceof Error ? err.message : "unknown error"}\n`);
    return 3;
  } finally {
    await pool?.end();
  }
}
