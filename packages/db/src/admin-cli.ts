#!/usr/bin/env node
/**
 * Operator CLI (reads DATABASE_URL; never prints it). Every change is audited.
 *   node dist/admin-cli.js org create <slug> <name...>
 *   node dist/admin-cli.js role grant  <github_user_id> <org_slug> <org_admin|maintainer|viewer>
 *   node dist/admin-cli.js role revoke <github_user_id> <org_slug> <role>
 *   node dist/admin-cli.js role list   <org_slug>
 *   node dist/admin-cli.js platform grant  <github_user_id> [note...]
 *   node dist/admin-cli.js platform revoke <github_user_id>
 *   node dist/admin-cli.js platform list
 *   node dist/admin-cli.js repo link   <org_slug> <project_slug> <owner/name>
 *   node dist/admin-cli.js repo unlink <org_slug> <project_slug> <owner/name>
 *   node dist/admin-cli.js repo list   <org_slug>
 *   node dist/admin-cli.js release manifest create <org_slug> <project_slug> <file.json> <github_user_id>
 *   node dist/admin-cli.js release manifest show   <org_slug> <project_slug> <digest>
 *   node dist/admin-cli.js release manifest list   <org_slug> <project_slug>
 *   node dist/admin-cli.js release eligibility   <org_slug> <project_slug> <environment> <manifest_digest> <target_sha> <pipeline_run_id>
 */
import type { Pool } from "pg";
import {
  checkReleaseEligibility,
  CliUsageError,
  createOrg,
  createReleaseManifestFromFile,
  grantPlatformAdmin,
  grantRole,
  linkProjectRepo,
  listBindings,
  listPlatformAdmins,
  listProjectRepos,
  listReleaseManifests,
  revokePlatformAdmin,
  revokeRole,
  showReleaseManifest,
  unlinkProjectRepo,
  validateReleaseEligibilityArgs,
} from "./admin";
import { parseGithubUserId } from "./allowlist";
import { createPool } from "./client";
import { loadReleasePolicy } from "./policy-loader";

function requirePool(): Pool {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  return createPool(url, { max: 1 });
}

async function main(): Promise<number> {
  const [area, cmd, ...rest] = process.argv.slice(2);

  if (area === "release" && cmd === "eligibility") {
    if (rest.length !== 6) {
      throw new CliUsageError(
        "usage: admin-cli.js release eligibility <org_slug> <project_slug> <environment> <manifest_digest> <target_sha> <pipeline_run_id>",
      );
    }
    const args = validateReleaseEligibilityArgs({
      orgSlug: rest[0]!,
      projectSlug: rest[1]!,
      environment: rest[2]!,
      manifestDigest: rest[3]!,
      targetSha: rest[4]!,
      pipelineRunId: rest[5]!,
    });
    const policyPrecheck = loadReleasePolicy({
      filePath: process.env.APPROVAL_POLICY_FILE ?? null,
    });
    if (!policyPrecheck.ok) {
      process.stdout.write(`eligible=false reasons=${policyPrecheck.reason}\n`);
      return 3;
    }

    const pool = requirePool();
    try {
      const outcome = await checkReleaseEligibility(pool, args);
      if (outcome.status === "policy_error") {
        process.stdout.write(`eligible=false reasons=${outcome.reason}\n`);
        return 3;
      }
      if (outcome.result.eligible) {
        process.stdout.write(
          `eligible=true receipt=${outcome.result.receiptId} approver=${outcome.result.approverGithubUserId} expires_at=${outcome.result.expiresAt.toISOString()}\n`,
        );
        return 0;
      }
      process.stdout.write(`eligible=false reasons=${outcome.result.reasons.join(",")}\n`);
      return 1;
    } finally {
      await pool.end();
    }
  }

  const pool = requirePool();
  try {
    if (area === "org" && cmd === "create" && rest.length >= 2) {
      const id = await createOrg(pool, rest[0]!, rest.slice(1).join(" "));
      console.warn(`created org ${rest[0]} (${id})`);
    } else if (area === "role" && (cmd === "grant" || cmd === "revoke") && rest.length === 3) {
      const id = parseGithubUserId(rest[0]);
      const changed =
        cmd === "grant"
          ? await grantRole(pool, id, rest[1]!, rest[2]!)
          : await revokeRole(pool, id, rest[1]!, rest[2]!);
      console.warn(changed ? `${cmd} ok` : `no change (${cmd === "grant" ? "already granted" : "binding not found"})`);
    } else if (area === "role" && cmd === "list" && rest.length === 1) {
      console.warn(JSON.stringify(await listBindings(pool, rest[0]!)));
    } else if (area === "platform" && cmd === "grant" && rest.length >= 1) {
      const changed = await grantPlatformAdmin(
        pool,
        parseGithubUserId(rest[0]),
        rest.length > 1 ? rest.slice(1).join(" ") : undefined,
      );
      console.warn(changed ? "grant ok" : "no change (already a platform admin)");
    } else if (area === "platform" && cmd === "revoke" && rest.length === 1) {
      console.warn((await revokePlatformAdmin(pool, parseGithubUserId(rest[0]))) ? "revoke ok" : "no change (not a platform admin)");
    } else if (area === "platform" && cmd === "list" && rest.length === 0) {
      console.warn(JSON.stringify(await listPlatformAdmins(pool)));
    } else if (area === "repo" && cmd === "link" && rest.length === 3) {
      const changed = await linkProjectRepo(pool, rest[0]!, rest[1]!, rest[2]!);
      console.warn(changed ? "link ok" : "no change (already linked)");
    } else if (area === "repo" && cmd === "unlink" && rest.length === 3) {
      const changed = await unlinkProjectRepo(pool, rest[0]!, rest[1]!, rest[2]!);
      console.warn(changed ? "unlink ok" : "no change (link not found)");
    } else if (area === "repo" && cmd === "list" && rest.length === 1) {
      console.warn(JSON.stringify(await listProjectRepos(pool, rest[0]!)));
    } else if (area === "release" && cmd === "manifest" && rest[0] === "create" && rest.length === 5) {
      const githubUserId = parseGithubUserId(rest[4]);
      const res = await createReleaseManifestFromFile(pool, rest[1]!, rest[2]!, rest[3]!, githubUserId);
      process.stdout.write(`digest=${res.digest} target_sha=${res.targetSha} ${res.status}\n`);
    } else if (area === "release" && cmd === "manifest" && rest[0] === "show" && rest.length === 4) {
      const res = await showReleaseManifest(pool, rest[1]!, rest[2]!, rest[3]!);
      process.stdout.write(`${res.canonicalJson}\nverified=${res.verified}\n`);
    } else if (area === "release" && cmd === "manifest" && rest[0] === "list" && rest.length === 3) {
      const items = await listReleaseManifests(pool, rest[1]!, rest[2]!);
      for (const item of items) {
        process.stdout.write(
          `digest=${item.digest} version=${item.releaseVersion} kind=${item.kind} target_sha=${item.targetSha} created_at=${item.createdAt.toISOString()}\n`,
        );
      }
    } else {
      throw new Error(
        "usage: admin-cli.js org create <slug> <name> | role grant|revoke <github_user_id> <org_slug> <role> | role list <org_slug> | platform grant <github_user_id> [note] | platform revoke <github_user_id> | platform list | repo link|unlink <org_slug> <project_slug> <owner/name> | repo list <org_slug> | release manifest create <org_slug> <project_slug> <file.json> <github_user_id> | release manifest show <org_slug> <project_slug> <digest> | release manifest list <org_slug> <project_slug> | release eligibility <org_slug> <project_slug> <environment> <manifest_digest> <target_sha> <pipeline_run_id>",
      );
    }
    return 0;
  } finally {
    await pool.end();
  }
}

main()
  .then((code) => {
    if (code !== 0) process.exit(code);
  })
  .catch((err: unknown) => {
    console.error("admin failed:", err instanceof Error ? err.message : "unknown error");
    process.exit(err instanceof CliUsageError ? 2 : 1);
  });
