#!/usr/bin/env node
/**
 * Operator CLI (reads DATABASE_URL; never prints it). Every change is audited.
 *   node dist/admin-cli.js org create <slug> <name...>
 *   node dist/admin-cli.js org timezone set <org_slug> <tz>
 *   node dist/admin-cli.js org timezone show <org_slug>
 *   node dist/admin-cli.js org onboard-check <org_slug> <github_user_id> [--json] [--default-org <slug>]   (read-only, ONB-1)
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
 *   node dist/admin-cli.js release train open      <org_slug> <project_slug> <github_user_id> [--window HH:MM]
 *   node dist/admin-cli.js release train attach    <org_slug> <project_slug> <train_date> <manifest_digest> <github_user_id> [--window HH:MM]
 *   node dist/admin-cli.js release train list      <org_slug> <project_slug>
 *   node dist/admin-cli.js release hotfix open     <org_slug> <project_slug> <incident_id> <severity> <justification_file> <github_user_id>
 *   node dist/admin-cli.js release hotfix advance  <org_slug> <project_slug> <incident_id> <to_state> <evidence.json> <github_user_id>
 *   node dist/admin-cli.js release hotfix attach-manifest <org_slug> <project_slug> <incident_id> <manifest_digest> <github_user_id>
 *   node dist/admin-cli.js release hotfix show     <org_slug> <project_slug> <incident_id>
 *   node dist/admin-cli.js release hotfix list     <org_slug> <project_slug>
 *   node dist/admin-cli.js release eligibility   <org_slug> <project_slug> <environment> <manifest_digest> <target_sha> <pipeline_run_id>
 *   node dist/admin-cli.js release gate          <org_slug> <project_slug> <manifest_digest> <target_sha> <pipeline_run_id> <api_image> <web_image>
 *   node dist/admin-cli.js release deployment record   <gate arguments> <receipt_id> --health passed --smoke passed --public-smoke passed|skipped|not_configured
 *   node dist/admin-cli.js release deployment withdraw <org_slug> <project_slug> <rollback|manual_release|other> <github_user_id>
 *   node dist/admin-cli.js release deployment list     <org_slug> <project_slug>
 *   node dist/admin-cli.js support retention run (--dry-run | --yes-delete-data) [--days N]
 *   node dist/admin-cli.js run-events retention run (--dry-run | --yes-delete-data) [--days N]
 *   node dist/admin-cli.js worker-instances retention run (--dry-run | --yes-delete-data) [--days N]
 *   node dist/admin-cli.js budget org set  <org_slug> <provider> <usd> <github_user_id> [--timezone <tz>]
 *   node dist/admin-cli.js budget org list [org_slug]
 *   node dist/admin-cli.js github installation add    <org_slug> <installation_id> <account_login> <github_user_id>
 *   node dist/admin-cli.js github installation revoke <installation_id> <github_user_id>
 *   node dist/admin-cli.js github installation list   <org_slug>
 *   node dist/admin-cli.js provider secret-ref set    <org_slug> <account_slug> <ref> <github_user_id>
 *   node dist/admin-cli.js provider secret-ref clear  <org_slug> <account_slug> <github_user_id>
 *   node dist/admin-cli.js provider secret rewrap     --to-kek <N> <actor_github_user_id> [--batch <n>] [--dry-run]
 *   node dist/admin-cli.js provider usage-mode set    <org_slug> <account_slug> <api|assisted> <github_user_id>
 *   node dist/admin-cli.js passkey list    <github_user_id>
 *   node dist/admin-cli.js passkey revoke  <github_user_id> <credential_id|all> <actor_github_user_id>
 *   node dist/admin-cli.js audit seal verify [--anchor <file>] [--max-lag-minutes N] [--restored-after-seq N]   (read-only, P1-08E)
 *   node dist/admin-cli.js audit seal head   (read-only, P1-08F; one anchor line; exit 0 / 2 usage / 3 cannot read / 4 no seals)
 */
import type { Pool } from "pg";
import { parseSupportRetentionArgs, purgeExpiredSupportData } from "./support-retention";
import { parseRunEventsRetentionArgs, purgeExpiredRunEvents } from "./run-events-retention";
import {
  parseWorkerInstanceRetentionArgs,
  purgeExpiredWorkerInstances,
} from "./worker-instance-retention";
import {
  advanceHotfix,
  attachHotfixManifest,
  attachReleaseTrainManifest,
  checkReleaseEligibility,
  checkReleaseGate,
  clearProviderAccountSecretRef,
  CliUsageError,
  addOrgGithubInstallation,
  createOrg,
  createReleaseManifestFromFile,
  createRunnerCredential,
  formatKekVersionCounts,
  grantPlatformAdmin,
  grantRole,
  linkProjectRepo,
  listBindings,
  listHotfixes,
  listOrgBudgets,
  listOrgGithubInstallations,
  listPlatformAdmins,
  listProjectRepos,
  listReleaseManifests,
  listReleaseTrains,
  listRunnerCredentials,
  listUserPasskeys,
  openHotfix,
  openReleaseTrain,
  parseProviderSecretRewrapArgs,
  revokeOrgGithubInstallation,
  revokePlatformAdmin,
  revokeRole,
  revokeRunnerCredential,
  rewrapProviderSecrets,
  revokeUserPasskey,
  setOrgBudget,
  setOrgTimezone,
  setProviderAccountSecretRef,
  setProviderAccountUsageMode,
  showHotfix,
  showOrgTimezone,
  showReleaseManifest,
  unlinkProjectRepo,
  validateAdvanceHotfixArgs,
  validateAttachHotfixManifestArgs,
  validateAttachReleaseTrainArgs,
  validateOpenHotfixArgs,
  validateOpenReleaseTrainArgs,
  validateReleaseEligibilityArgs,
  validateReleaseGateArgs,
  validateSetOrgBudgetArgs,
} from "./admin";
import { parseGithubUserId } from "./allowlist";
import { runAuditSealHead, runAuditSealVerify } from "./audit-seal-verify";
import { createPool } from "./client";
import { runReleaseDeployment } from "./deployment-records";
import { runOrgOnboardCheck } from "./org-onboard-check";
import { loadReleasePolicy } from "./policy-loader";

function parseOptionalWindowFlag(
  tokens: readonly string[],
  expectedPositionalCount: number,
  usage: string,
): { positional: string[]; window?: string } {
  const positional: string[] = [];
  let windowValue: string | undefined;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if (tok === "--window") {
      const next = tokens[i + 1];
      if (next === undefined || windowValue !== undefined) {
        throw new CliUsageError(usage);
      }
      windowValue = next;
      i += 1;
    } else if (tok.startsWith("--window=")) {
      if (windowValue !== undefined) {
        throw new CliUsageError(usage);
      }
      windowValue = tok.slice("--window=".length);
    } else if (tok.startsWith("-")) {
      throw new CliUsageError(usage);
    } else {
      positional.push(tok);
    }
  }

  if (positional.length !== expectedPositionalCount) {
    throw new CliUsageError(usage);
  }
  return windowValue !== undefined ? { positional, window: windowValue } : { positional };
}

function parseOptionalTimezoneFlag(
  tokens: readonly string[],
  expectedPositionalCount: number,
  usage: string,
): { positional: string[]; timezone?: string } {
  const positional: string[] = [];
  let timezoneValue: string | undefined;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if (tok === "--timezone") {
      const next = tokens[i + 1];
      if (next === undefined || timezoneValue !== undefined) {
        throw new CliUsageError(usage);
      }
      timezoneValue = next;
      i += 1;
    } else if (tok.startsWith("--timezone=")) {
      if (timezoneValue !== undefined) {
        throw new CliUsageError(usage);
      }
      timezoneValue = tok.slice("--timezone=".length);
    } else if (tok.startsWith("-")) {
      throw new CliUsageError(usage);
    } else {
      positional.push(tok);
    }
  }

  if (positional.length !== expectedPositionalCount) {
    throw new CliUsageError(usage);
  }
  return timezoneValue !== undefined ? { positional, timezone: timezoneValue } : { positional };
}

function parseRunnerCredentialCreateArgs(tokens: readonly string[]): {
  orgSlug: string;
  label: string;
  expiresDays: number;
  githubUserId: number;
  maxConcurrency: number;
} {
  const usage =
    "usage: admin-cli.js runner credential create <org_slug> <label> <expires_days 1..90> <github_user_id> [--max-concurrency 1|2]";
  const positional: string[] = [];
  let maxConcurrencyRaw: string | undefined;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if (tok === "--max-concurrency") {
      const next = tokens[i + 1];
      if (next === undefined || maxConcurrencyRaw !== undefined) {
        throw new CliUsageError(usage);
      }
      maxConcurrencyRaw = next;
      i += 1;
    } else if (tok.startsWith("--max-concurrency=")) {
      if (maxConcurrencyRaw !== undefined) {
        throw new CliUsageError(usage);
      }
      maxConcurrencyRaw = tok.slice("--max-concurrency=".length);
    } else if (tok.startsWith("-")) {
      throw new CliUsageError(usage);
    } else {
      positional.push(tok);
    }
  }

  if (positional.length !== 4) {
    throw new CliUsageError(usage);
  }
  const expiresDaysRaw = positional[2]!;
  if (!/^\d+$/.test(expiresDaysRaw)) {
    throw new CliUsageError(usage);
  }
  const expiresDays = Number(expiresDaysRaw);
  const githubUserId = parseGithubUserId(positional[3]);
  let maxConcurrency = 1;
  if (maxConcurrencyRaw !== undefined) {
    if (!/^[12]$/.test(maxConcurrencyRaw)) {
      throw new CliUsageError(usage);
    }
    maxConcurrency = Number(maxConcurrencyRaw);
  }
  return {
    orgSlug: positional[0]!,
    label: positional[1]!,
    expiresDays,
    githubUserId,
    maxConcurrency,
  };
}

function requirePool(): Pool {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  return createPool(url, { max: 1 });
}

async function main(): Promise<number> {
  const [area, cmd, ...rest] = process.argv.slice(2);

  if (area === "org" && cmd === "onboard-check") {
    const pool = requirePool();
    try {
      return await runOrgOnboardCheck(pool, rest);
    } finally {
      await pool.end();
    }
  }

  if (area === "audit" && cmd === "seal" && rest[0] === "head") {
    return await runAuditSealHead([cmd, ...rest], {
      openPool: requirePool,
      write: (text) => process.stdout.write(text),
      writeError: (text) => process.stderr.write(text),
    });
  }

  if (area === "audit") {
    // Exit 0 ok / 1 mismatch / 2 usage / 3 could not verify. Database errors are 3 here, not the generic 1.
    return await runAuditSealVerify([cmd ?? "", ...rest], {
      openPool: requirePool,
      write: (text) => process.stdout.write(text),
    });
  }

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

  if (area === "release" && cmd === "deployment") {
    return await runReleaseDeployment(rest, {
      openPool: requirePool,
      write: (text) => process.stdout.write(text),
      writeError: (text) => process.stderr.write(text),
    });
  }

  if (area === "support" && cmd === "retention") {
    const opts = parseSupportRetentionArgs(rest);
    const pool = requirePool();
    try {
      const r = await purgeExpiredSupportData(pool, {
        retentionDays: opts.days,
        dryRun: opts.dryRun,
        source: "cli",
      });
      const t = r.total;
      process.stdout.write(
        `retention dry_run=${r.dryRun} cutoff=${r.cutoff} orgs=${Object.keys(r.byOrg).length} tickets=${t.tickets} ticket_task_links=${t.ticketTaskLinks} ticket_hotfix_links=${t.ticketHotfixLinks} severity_decisions=${t.severityDecisions} fix_verifications=${t.fixVerifications} messages=${t.messages} conversations=${t.conversations}\n`,
      );
      return 0;
    } finally {
      await pool.end();
    }
  }

  if (area === "run-events" && cmd === "retention") {
    const opts = parseRunEventsRetentionArgs(rest);
    const pool = requirePool();
    try {
      const r = await purgeExpiredRunEvents(pool, { retentionDays: opts.days, dryRun: opts.dryRun, source: "cli" });
      process.stdout.write(
        `run_events retention dry_run=${r.dryRun} cutoff=${r.cutoff} orgs=${Object.keys(r.byOrg).length} events=${r.total}\n`,
      );
      return 0;
    } finally {
      await pool.end();
    }
  }

  if (area === "worker-instances" && cmd === "retention") {
    const opts = parseWorkerInstanceRetentionArgs(rest);
    const pool = requirePool();
    try {
      const r = await purgeExpiredWorkerInstances(pool, {
        retentionDays: opts.days,
        dryRun: opts.dryRun,
        source: "cli",
      });
      process.stdout.write(
        `worker_instances retention dry_run=${r.dryRun} cutoff=${r.cutoff} deleted=${r.deleted} skipped=${r.skipped}\n`,
      );
      return 0;
    } finally {
      await pool.end();
    }
  }

  if (area === "release" && cmd === "gate") {
    if (rest.length !== 7) {
      throw new CliUsageError(
        "usage: admin-cli.js release gate <org_slug> <project_slug> <manifest_digest> <target_sha> <pipeline_run_id> <api_image> <web_image>",
      );
    }
    const args = validateReleaseGateArgs({
      orgSlug: rest[0]!,
      projectSlug: rest[1]!,
      manifestDigest: rest[2]!,
      targetSha: rest[3]!,
      pipelineRunId: rest[4]!,
      apiImage: rest[5]!,
      webImage: rest[6]!,
    });
    const policyPrecheck = loadReleasePolicy({
      filePath: process.env.APPROVAL_POLICY_FILE ?? null,
    });
    if (!policyPrecheck.ok) {
      process.stdout.write(`gate=refused reasons=${policyPrecheck.reason}\n`);
      return 3;
    }

    const pool = requirePool();
    try {
      const outcome = await checkReleaseGate(pool, args);
      if (outcome.status === "policy_error") {
        process.stdout.write(`gate=refused reasons=${outcome.reason}\n`);
        return 3;
      }
      if (outcome.result.ok) {
        process.stdout.write(
          `gate=pass receipt=${outcome.result.receiptId} expires_at=${outcome.result.expiresAt.toISOString()}\n`,
        );
        return 0;
      }
      process.stdout.write(`gate=refused reasons=${outcome.result.reasons.join(",")}\n`);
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
    } else if (area === "org" && cmd === "timezone" && rest[0] === "set") {
      if (rest.length !== 3) {
        throw new CliUsageError("usage: admin-cli.js org timezone set <org_slug> <tz>");
      }
      const res = await setOrgTimezone(pool, rest[1]!, rest[2]!);
      process.stdout.write(
        `org=${res.orgSlug} previous_timezone=${res.previousTimezone} timezone=${res.timezone}\n`,
      );
    } else if (area === "org" && cmd === "timezone" && rest[0] === "show") {
      if (rest.length !== 2) {
        throw new CliUsageError("usage: admin-cli.js org timezone show <org_slug>");
      }
      const res = await showOrgTimezone(pool, rest[1]!);
      process.stdout.write(`org=${res.orgSlug} timezone=${res.timezone}\n`);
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
    } else if (area === "release" && cmd === "train" && rest[0] === "open") {
      const usage =
        "usage: admin-cli.js release train open <org_slug> <project_slug> <github_user_id> [--window HH:MM]";
      const parsed = parseOptionalWindowFlag(rest.slice(1), 3, usage);
      const args = validateOpenReleaseTrainArgs({
        orgSlug: parsed.positional[0]!,
        projectSlug: parsed.positional[1]!,
        githubUserId: parsed.positional[2]!,
        window: parsed.window,
      });
      const res = await openReleaseTrain(pool, args);
      if (res.status === "refused") {
        process.stdout.write(`refused reason=${res.reason}\n`);
        return 1;
      }
      if (res.status === "opened") {
        process.stdout.write(
          parsed.window !== undefined
            ? `opened train=${res.id} date=${res.trainDate} window=${res.trainWindow} state=${res.state}\n`
            : `opened train=${res.id} date=${res.trainDate} state=${res.state}\n`,
        );
      } else {
        process.stdout.write(
          parsed.window !== undefined
            ? `exists train=${res.id} state=${res.state} date=${res.trainDate} window=${res.trainWindow}\n`
            : `exists train=${res.id} state=${res.state} date=${res.trainDate}\n`,
        );
      }
    } else if (area === "release" && cmd === "train" && rest[0] === "attach") {
      const usage =
        "usage: admin-cli.js release train attach <org_slug> <project_slug> <train_date> <manifest_digest> <github_user_id> [--window HH:MM]";
      const parsed = parseOptionalWindowFlag(rest.slice(1), 5, usage);
      const args = validateAttachReleaseTrainArgs({
        orgSlug: parsed.positional[0]!,
        projectSlug: parsed.positional[1]!,
        trainDate: parsed.positional[2]!,
        manifestDigest: parsed.positional[3]!,
        githubUserId: parsed.positional[4]!,
        trainWindow: parsed.window,
      });
      const res = await attachReleaseTrainManifest(pool, args);
      process.stdout.write(
        `attached train=${res.id} date=${res.trainDate} window=${res.trainWindow} state=${res.state} manifest=${res.manifestDigest}\n`,
      );
    } else if (area === "release" && cmd === "train" && rest[0] === "list") {
      if (rest.length !== 3) {
        throw new CliUsageError(
          "usage: admin-cli.js release train list <org_slug> <project_slug>",
        );
      }
      const items = await listReleaseTrains(pool, rest[1]!, rest[2]!);
      for (const item of items) {
        process.stdout.write(
          `train=${item.id} date=${item.trainDate} state=${item.state} manifest=${item.manifestDigest ?? "none"} window=${item.trainWindow} opened_by=${item.openedByGithubUserId} created_at=${item.createdAt.toISOString()}\n`,
        );
      }
    } else if (area === "release" && cmd === "hotfix" && rest[0] === "open") {
      if (rest.length !== 7) {
        throw new CliUsageError(
          "usage: admin-cli.js release hotfix open <org_slug> <project_slug> <incident_id> <severity> <justification_file> <github_user_id>",
        );
      }
      const args = validateOpenHotfixArgs({
        orgSlug: rest[1]!,
        projectSlug: rest[2]!,
        incidentId: rest[3]!,
        severity: rest[4]!,
        justificationFile: rest[5]!,
        githubUserId: rest[6]!,
      });
      const res = await openHotfix(pool, args);
      if (res.status === "policy_error") {
        process.stdout.write(`refused reason=${res.reason}\n`);
        return 3;
      }
      if (res.status === "refused") {
        process.stdout.write(`refused reasons=${res.reasons.join(",")}\n`);
        return 1;
      }
      process.stdout.write(
        `opened hotfix=${res.id} incident=${res.incidentId} severity=${res.severity} state=${res.state}\nnotification=queued\n`,
      );
    } else if (area === "release" && cmd === "hotfix" && rest[0] === "attach-manifest") {
      if (rest.length !== 6) {
        throw new CliUsageError(
          "usage: admin-cli.js release hotfix attach-manifest <org_slug> <project_slug> <incident_id> <manifest_digest> <github_user_id>",
        );
      }
      const args = validateAttachHotfixManifestArgs({
        orgSlug: rest[1]!,
        projectSlug: rest[2]!,
        incidentId: rest[3]!,
        manifestDigest: rest[4]!,
        githubUserId: rest[5]!,
      });
      const res = await attachHotfixManifest(pool, args);
      if (res.status === "policy_error") {
        process.stdout.write(`refused reason=${res.reason}\n`);
        return 3;
      }
      if (res.status === "refused") {
        process.stdout.write(`refused reasons=${res.reasons.join(",")}\n`);
        return 1;
      }
      process.stdout.write(
        `attached hotfix=${res.id} incident=${res.incidentId} manifest=${res.manifestDigest}\n`,
      );
    } else if (area === "release" && cmd === "hotfix" && rest[0] === "advance") {
      if (rest.length !== 7) {
        throw new CliUsageError(
          "usage: admin-cli.js release hotfix advance <org_slug> <project_slug> <incident_id> <to_state> <evidence.json> <github_user_id>",
        );
      }
      const args = validateAdvanceHotfixArgs({
        orgSlug: rest[1]!,
        projectSlug: rest[2]!,
        incidentId: rest[3]!,
        toState: rest[4]!,
        evidenceFile: rest[5]!,
        githubUserId: rest[6]!,
      });
      const res = await advanceHotfix(pool, args);
      if (res.status === "policy_error") {
        process.stdout.write(`refused reason=${res.reason}\n`);
        return 3;
      }
      if (res.status === "refused") {
        process.stdout.write(`refused reasons=${res.reasons.join(",")}\n`);
        return 1;
      }
      process.stdout.write(
        `advanced hotfix=${res.id} incident=${res.incidentId} from=${res.fromState} to=${res.toState}\n`,
      );
    } else if (area === "release" && cmd === "hotfix" && rest[0] === "show") {
      if (rest.length !== 4) {
        throw new CliUsageError(
          "usage: admin-cli.js release hotfix show <org_slug> <project_slug> <incident_id>",
        );
      }
      const item = await showHotfix(pool, rest[1]!, rest[2]!, rest[3]!);
      process.stdout.write(
        `hotfix=${item.id} incident=${item.incidentId} severity=${item.severity} state=${item.state} branch=${item.branchName ?? "none"} manifest=${item.manifestDigest ?? "none"} events=${item.events.length}\n`,
      );
      for (const ev of item.events) {
        process.stdout.write(
          `event=${ev.id} from=${ev.fromState ?? "null"} to=${ev.toState} actor=${ev.actorGithubUserId} created_at=${ev.createdAt.toISOString()}\n`,
        );
      }
    } else if (area === "release" && cmd === "hotfix" && rest[0] === "list") {
      if (rest.length !== 3) {
        throw new CliUsageError(
          "usage: admin-cli.js release hotfix list <org_slug> <project_slug>",
        );
      }
      const items = await listHotfixes(pool, rest[1]!, rest[2]!);
      for (const item of items) {
        process.stdout.write(
          `hotfix=${item.id} incident=${item.incidentId} severity=${item.severity} state=${item.state} branch=${item.branchName ?? "none"} manifest=${item.manifestDigest ?? "none"} created_at=${item.createdAt.toISOString()}\n`,
        );
      }
    } else if (area === "budget" && cmd === "org" && rest[0] === "set") {
      const usage =
        "usage: admin-cli.js budget org set <org_slug> <provider> <usd> <github_user_id> [--timezone <tz>]";
      const parsed = parseOptionalTimezoneFlag(rest.slice(1), 4, usage);
      const args = validateSetOrgBudgetArgs({
        orgSlug: parsed.positional[0]!,
        provider: parsed.positional[1]!,
        usd: parsed.positional[2]!,
        githubUserId: parsed.positional[3]!,
        timezone: parsed.timezone,
      });
      const row = await setOrgBudget(pool, args);
      process.stdout.write(
        `org=${row.orgSlug} provider=${row.provider} monthly_budget_usd_micros=${row.monthlyBudgetUsdMicros} timezone=${row.timezone} updated_by=${row.updatedByGithubUserId ?? "null"}\n`,
      );
    } else if (area === "budget" && cmd === "org" && rest[0] === "list") {
      if (rest.length > 2) {
        throw new CliUsageError("usage: admin-cli.js budget org list [org_slug]");
      }
      const items = await listOrgBudgets(pool, rest[1]);
      for (const item of items) {
        process.stdout.write(
          `org=${item.orgSlug} provider=${item.provider} monthly_budget_usd_micros=${item.monthlyBudgetUsdMicros} timezone=${item.timezone} updated_by=${item.updatedByGithubUserId ?? "null"} updated_at=${item.updatedAt.toISOString()}\n`,
        );
      }
    } else if (area === "runner" && cmd === "credential" && rest[0] === "create") {
      const args = parseRunnerCredentialCreateArgs(rest.slice(1));
      const created = await createRunnerCredential(pool, args);
      process.stdout.write(
        `id=${created.id} org=${created.orgSlug} label=${created.label} max_concurrency=${created.maxConcurrency} expires_at=${created.expiresAt.toISOString()} token=${created.token}\n`,
      );
    } else if (area === "runner" && cmd === "credential" && rest[0] === "revoke") {
      if (rest.length !== 3) {
        throw new CliUsageError(
          "usage: admin-cli.js runner credential revoke <credential_id> <github_user_id>",
        );
      }
      const res = await revokeRunnerCredential(pool, {
        credentialId: rest[1]!,
        githubUserId: parseGithubUserId(rest[2]),
      });
      process.stdout.write(
        `${res.revoked ? "revoked" : "already_revoked"} id=${res.id} label=${res.label} revoked_at=${res.revokedAt?.toISOString() ?? "null"}\n`,
      );
    } else if (area === "runner" && cmd === "credential" && rest[0] === "list") {
      if (rest.length !== 2) {
        throw new CliUsageError("usage: admin-cli.js runner credential list <org_slug>");
      }
      const items = await listRunnerCredentials(pool, rest[1]!);
      for (const item of items) {
        process.stdout.write(
          `id=${item.id} label=${item.label} sha256_prefix=${item.tokenSha256Prefix} max_concurrency=${item.maxConcurrency} created_by=${item.createdByGithubUserId} created_at=${item.createdAt.toISOString()} expires_at=${item.expiresAt.toISOString()} revoked_at=${item.revokedAt?.toISOString() ?? "null"}\n`,
        );
      }
    } else if (area === "github" && cmd === "installation" && rest[0] === "add") {
      if (rest.length !== 5) {
        throw new CliUsageError(
          "usage: admin-cli.js github installation add <org_slug> <installation_id> <account_login> <github_user_id>",
        );
      }
      const instId = Number(rest[2]);
      if (!/^[1-9]\d{0,15}$/.test(rest[2]!) || !Number.isSafeInteger(instId)) {
        throw new CliUsageError("installation_id must be a positive integer");
      }
      const added = await addOrgGithubInstallation(pool, {
        orgSlug: rest[1]!,
        installationId: instId,
        accountLogin: rest[3]!,
        githubUserId: parseGithubUserId(rest[4]),
      });
      process.stdout.write(
        `id=${added.id} org=${added.orgSlug} installation_id=${added.installationId} account_login=${added.accountLogin} created_at=${added.createdAt.toISOString()}\n`,
      );
    } else if (area === "github" && cmd === "installation" && rest[0] === "revoke") {
      if (rest.length !== 3) {
        throw new CliUsageError(
          "usage: admin-cli.js github installation revoke <installation_id> <github_user_id>",
        );
      }
      const instId = Number(rest[1]);
      if (!/^[1-9]\d{0,15}$/.test(rest[1]!) || !Number.isSafeInteger(instId)) {
        throw new CliUsageError("installation_id must be a positive integer");
      }
      const res = await revokeOrgGithubInstallation(pool, {
        installationId: instId,
        githubUserId: parseGithubUserId(rest[2]),
      });
      process.stdout.write(
        `${res.revoked ? "revoked" : "already_revoked"} id=${res.id} installation_id=${res.installationId} account_login=${res.accountLogin} revoked_at=${res.revokedAt?.toISOString() ?? "null"}\n`,
      );
    } else if (area === "github" && cmd === "installation" && rest[0] === "list") {
      if (rest.length !== 2) {
        throw new CliUsageError("usage: admin-cli.js github installation list <org_slug>");
      }
      const items = await listOrgGithubInstallations(pool, rest[1]!);
      for (const item of items) {
        process.stdout.write(
          `id=${item.id} org=${item.orgSlug} installation_id=${item.installationId} account_login=${item.accountLogin} created_by=${item.createdByGithubUserId} created_at=${item.createdAt.toISOString()} revoked_at=${item.revokedAt?.toISOString() ?? "null"}\n`,
        );
      }
    } else if (area === "provider" && cmd === "secret-ref" && rest[0] === "set") {
      if (rest.length !== 5) {
        throw new CliUsageError(
          "usage: admin-cli.js provider secret-ref set <org_slug> <account_slug> <ref> <github_user_id>",
        );
      }
      const res = await setProviderAccountSecretRef(pool, {
        orgSlug: rest[1]!,
        accountSlug: rest[2]!,
        secretRef: rest[3]!,
        githubUserId: parseGithubUserId(rest[4]),
      });
      process.stdout.write(
        `account_id=${res.accountId} org=${res.orgSlug} account=${res.accountSlug} provider=${res.provider} status=${res.status}\n`,
      );
    } else if (area === "provider" && cmd === "secret-ref" && rest[0] === "clear") {
      if (rest.length !== 4) {
        throw new CliUsageError(
          "usage: admin-cli.js provider secret-ref clear <org_slug> <account_slug> <github_user_id>",
        );
      }
      const res = await clearProviderAccountSecretRef(pool, {
        orgSlug: rest[1]!,
        accountSlug: rest[2]!,
        githubUserId: parseGithubUserId(rest[3]),
      });
      process.stdout.write(
        `account_id=${res.accountId} org=${res.orgSlug} account=${res.accountSlug} provider=${res.provider} status=${res.status}\n`,
      );
    } else if (area === "provider" && cmd === "secret" && rest[0] === "rewrap") {
      const args = parseProviderSecretRewrapArgs(rest.slice(1));
      const res = await rewrapProviderSecrets(pool, args);
      process.stdout.write(
        `provider_secret_rewrap dry_run=${res.dryRun} to_kek=${res.toVersion} rewrapped=${res.rewrappedCount} remaining=${res.remainingCount} by_version=${formatKekVersionCounts(res.countsByVersion)} remaining_by_version=${formatKekVersionCounts(res.remainingByVersion)}\n`,
      );
    } else if (area === "provider" && cmd === "usage-mode" && rest[0] === "set") {
      if (rest.length !== 5) {
        throw new CliUsageError(
          "usage: admin-cli.js provider usage-mode set <org_slug> <account_slug> <api|assisted> <github_user_id>",
        );
      }
      const res = await setProviderAccountUsageMode(pool, {
        orgSlug: rest[1]!,
        accountSlug: rest[2]!,
        usageMode: rest[3]!,
        githubUserId: parseGithubUserId(rest[4]),
      });
      process.stdout.write(
        `account_id=${res.accountId} org=${res.orgSlug} account=${res.accountSlug} provider=${res.provider} usage_mode=${res.usageMode} previous=${res.previousUsageMode}\n`,
      );
    } else if (area === "passkey" && cmd === "list") {
      if (rest.length !== 1) {
        throw new CliUsageError("usage: admin-cli.js passkey list <github_user_id>");
      }
      const items = await listUserPasskeys(pool, parseGithubUserId(rest[0]));
      for (const item of items) {
        process.stdout.write(
          `id=${item.id} label=${item.label ?? "-"} sign_count=${item.signCount} created_at=${item.createdAt.toISOString()} last_used_at=${item.lastUsedAt?.toISOString() ?? "null"} revoked_at=${item.revokedAt?.toISOString() ?? "null"}\n`,
        );
      }
    } else if (area === "passkey" && cmd === "revoke") {
      if (rest.length !== 3) {
        throw new CliUsageError(
          "usage: admin-cli.js passkey revoke <github_user_id> <credential_id|all> <actor_github_user_id>",
        );
      }
      const res = await revokeUserPasskey(pool, {
        githubUserId: parseGithubUserId(rest[0]),
        target: rest[1]!,
        actorGithubUserId: parseGithubUserId(rest[2]),
      });
      process.stdout.write(
        `github_user_id=${res.githubUserId} revoked_count=${res.revokedCount} ids=${res.revokedIds.join(",") || "none"}\n`,
      );
    } else {
      throw new Error(
        "usage: admin-cli.js org create <slug> <name> | role grant|revoke <github_user_id> <org_slug> <role> | role list <org_slug> | platform grant <github_user_id> [note] | platform revoke <github_user_id> | platform list | repo link|unlink <org_slug> <project_slug> <owner/name> | repo list <org_slug> | release manifest create <org_slug> <project_slug> <file.json> <github_user_id> | release manifest show <org_slug> <project_slug> <digest> | release manifest list <org_slug> <project_slug> | release train open <org_slug> <project_slug> <github_user_id> | release train attach <org_slug> <project_slug> <train_date> <manifest_digest> <github_user_id> | release train list <org_slug> <project_slug> | release hotfix open|attach-manifest|advance|show|list ... | release eligibility <org_slug> <project_slug> <environment> <manifest_digest> <target_sha> <pipeline_run_id> | release gate <org_slug> <project_slug> <manifest_digest> <target_sha> <pipeline_run_id> <api_image> <web_image> | release deployment record|withdraw|list ... | support retention run (--dry-run | --yes-delete-data) [--days N] | run-events retention run (--dry-run | --yes-delete-data) [--days N] | worker-instances retention run (--dry-run | --yes-delete-data) [--days N] | budget org set <org_slug> <provider> <usd> <github_user_id> [--timezone <tz>] | budget org list [org_slug] | audit seal verify [--anchor <file>] [--max-lag-minutes N] [--restored-after-seq N] | audit seal head",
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
