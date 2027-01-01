import { sql } from "drizzle-orm";
import { bigint, boolean, check, customType, date, foreignKey, index, integer, jsonb, numeric, pgTable, primaryKey, smallint, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";

/**
 * Typed Drizzle view of the schema created by migrations/*.up.sql.
 * The SQL migrations are the source of truth for DDL (constraints, triggers);
 * test/integration/drift.test.ts fails if columns here and in the database diverge.
 */

const bytea = customType<{ data: Buffer }>({
  dataType() {
    return "bytea";
  },
});

const tsvector = customType<{ data: string }>({
  dataType() {
    return "tsvector";
  },
});

const int8multirange = customType<{ data: string }>({
  dataType() {
    return "int8multirange";
  },
});

const xid8 = customType<{ data: string }>({
  dataType() {
    return "xid8";
  },
});

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const orgs = pgTable("orgs", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  timezone: text("timezone").notNull().default("Asia/Ho_Chi_Minh"),
  createdAt: ts("created_at").notNull().defaultNow(),
  archivedAt: ts("archived_at"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  // SDK-1 (migration 0057, ADR-013 §2.1/§2.2): per-org sdk_agent switch and per-run cost cap (NULL = proxy refuses).
  sdkAgentEnabled: boolean("sdk_agent_enabled").notNull().default(false),
  sdkAgentRunBudgetUsdMicros: bigint("sdk_agent_run_budget_usd_micros", { mode: "number" }),
});

export const users = pgTable("users", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  // GitHub user ids are well below 2^53, so number mode is safe.
  githubUserId: bigint("github_user_id", { mode: "number" }).notNull().unique(),
  githubLogin: text("github_login"),
  createdAt: ts("created_at").notNull().defaultNow(),
  disabledAt: ts("disabled_at"),
});

export const userAllowlist = pgTable("user_allowlist", {
  githubUserId: bigint("github_user_id", { mode: "number" }).primaryKey(),
  note: text("note"),
  addedByUserId: uuid("added_by_user_id").references(() => users.id),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const roles = pgTable(
  "roles",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id").notNull().references(() => orgs.id),
    key: text("key").notNull(),
    name: text("name").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [unique("roles_org_key_unique").on(t.orgId, t.key), unique("roles_id_org_unique").on(t.id, t.orgId)],
);

export const roleBindings = pgTable(
  "role_bindings",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id").notNull().references(() => orgs.id),
    userId: uuid("user_id").notNull().references(() => users.id),
    roleId: uuid("role_id").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "role_bindings_role_same_org_fk", columns: [t.roleId, t.orgId], foreignColumns: [roles.id, roles.orgId] }),
    unique("role_bindings_unique").on(t.userId, t.roleId),
    index("role_bindings_org_user_idx").on(t.orgId, t.userId),
  ],
);

export const webauthnCredentials = pgTable(
  "webauthn_credentials",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    credentialId: text("credential_id").notNull().unique(),
    label: text("label"),
    publicKey: bytea("public_key").notNull(),
    signCount: bigint("sign_count", { mode: "number" }).notNull().default(0),
    transports: text("transports")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    createdAt: ts("created_at").notNull().defaultNow(),
    lastUsedAt: ts("last_used_at"),
    revokedAt: ts("revoked_at"),
  },
  (t) => [index("webauthn_credentials_user_idx").on(t.userId)],
);

export const sessions = pgTable("sessions", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  /** SHA-256 of the session token. The token itself is never stored. */
  tokenHash: bytea("token_hash").notNull().unique(),
  createdAt: ts("created_at").notNull().defaultNow(),
  expiresAt: ts("expires_at").notNull(),
  revokedAt: ts("revoked_at"),
  /** Org the user is currently working in (P1-06). Tenant scope comes only from here. */
  activeOrgId: uuid("active_org_id").references(() => orgs.id),
  /** SEC-2: latest WebAuthn step-up verification timestamp and credential id for this session (5 min TTL). */
  stepUpAt: ts("step_up_at"),
  stepUpCredentialId: uuid("step_up_credential_id").references(() => webauthnCredentials.id, { onDelete: "set null" }),
});

export const webauthnChallenges = pgTable(
  "webauthn_challenges",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    purpose: text("purpose", { enum: ["registration", "step_up"] }).notNull(),
    challenge: text("challenge").notNull().unique(),
    createdAt: ts("created_at").notNull().defaultNow(),
    expiresAt: ts("expires_at").notNull(),
    usedAt: ts("used_at"),
  },
  (t) => [index("webauthn_challenges_session_purpose_idx").on(t.sessionId, t.purpose, t.createdAt)],
);

export const auditEvents = pgTable("audit_events", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  orgId: uuid("org_id").references(() => orgs.id),
  actorUserId: uuid("actor_user_id").references(() => users.id),
  actorGithubUserId: bigint("actor_github_user_id", { mode: "number" }),
  action: text("action").notNull(),
  targetType: text("target_type"),
  targetId: text("target_id"),
  requestId: text("request_id"),
  /** Must already be redacted (no tokens, emails, phone numbers, national ids). */
  metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
  occurredAt: ts("occurred_at").notNull().defaultNow(),
}, (t) => [
  index("audit_events_deploy_gate_idx")
    .on(t.targetId, t.id)
    .where(sql`${t.action} = 'release.deploy_gate_checked'`),
]);

/** P1-08D: hash chain over append-only tables. Written only by audit-seal.ts; append-only by trigger. */
export const auditSeals = pgTable(
  "audit_seals",
  {
    seq: bigint("seq", { mode: "bigint" }).primaryKey(),
    prevDigest: text("prev_digest").unique(),
    source: text("source", {
      enum: ["audit_events", "release_approvals", "release_manifests", "hotfix_events"],
    }).notNull(),
    covered: int8multirange("covered"),
    rowIds: uuid("row_ids").array(),
    rowCount: integer("row_count").notNull(),
    maxId: bigint("max_id", { mode: "bigint" }),
    snapXmin: xid8("snap_xmin").notNull(),
    snapXmax: xid8("snap_xmax").notNull(),
    sealXid: xid8("seal_xid").notNull(),
    canonVersion: smallint("canon_version").notNull(),
    rowsDigest: text("rows_digest").notNull(),
    sealDigest: text("seal_digest").notNull().unique(),
    sealedAt: ts("sealed_at").notNull(),
  },
  (t) => [
    check("audit_seals_row_count_check", sql`${t.rowCount} BETWEEN 1 AND 1000`),
    check("audit_seals_first_has_no_prev", sql`(${t.seq} = 1) = (${t.prevDigest} IS NULL)`),
  ],
);

export const releaseApprovals = pgTable(
  "release_approvals",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    projectId: uuid("project_id").notNull(),
    manifestId: uuid("manifest_id").notNull(),
    environment: text("environment", { enum: ["uat", "production"] }).notNull(),
    decision: text("decision", { enum: ["approved", "rejected"] }).notNull(),
    targetSha: text("target_sha").notNull(),
    releaseManifestDigest: text("release_manifest_digest").notNull(),
    pipelineRunId: text("pipeline_run_id").notNull(),
    approverGithubUserId: bigint("approver_github_user_id", { mode: "number" }).notNull(),
    sourceCommentId: bigint("source_comment_id", { mode: "number" }).notNull(),
    sourceRepoId: bigint("source_repo_id", { mode: "number" }).notNull(),
    sourceCommentUrl: text("source_comment_url").notNull(),
    decidedAt: ts("decided_at").notNull(),
    recordedAt: ts("recorded_at").notNull().defaultNow(),
  },
  (t) => [
    unique("release_approvals_source_comment_id_unique").on(t.sourceCommentId),
    unique("release_approvals_id_project_org_unique").on(t.id, t.projectId, t.orgId),
    foreignKey({
      name: "release_approvals_project_same_org_fk",
      columns: [t.projectId, t.orgId],
      foreignColumns: [projects.id, projects.orgId],
    }),
    foreignKey({
      name: "release_approvals_manifest_same_project_fk",
      columns: [t.manifestId, t.projectId, t.orgId],
      foreignColumns: [releaseManifests.id, releaseManifests.projectId, releaseManifests.orgId],
    }),
    index("release_approvals_org_env_idx").on(t.orgId, t.environment, t.decidedAt),
    index("release_approvals_org_project_decided_idx").on(t.orgId, t.projectId, t.decidedAt),
  ],
);

export const oauthLoginStates = pgTable("oauth_login_states", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  /** SHA-256 of the OAuth `state` value. */
  stateHash: bytea("state_hash").notNull().unique(),
  codeVerifier: text("code_verifier").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
  expiresAt: ts("expires_at").notNull(),
  usedAt: ts("used_at"),
});

export const rateLimitHits = pgTable(
  "rate_limit_hits",
  {
    scope: text("scope").notNull(),
    /** SHA-256 of the client key (e.g. IP). */
    bucket: bytea("bucket").notNull(),
    windowStart: ts("window_start").notNull(),
    hits: integer("hits").notNull(),
  },
  (t) => [primaryKey({ columns: [t.scope, t.bucket, t.windowStart] }), index("rate_limit_hits_window_idx").on(t.windowStart)],
);

export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    archivedAt: ts("archived_at"),
  },
  (t) => [unique("projects_org_slug_unique").on(t.orgId, t.slug), unique("projects_id_org_unique").on(t.id, t.orgId)],
);

export const providerAccounts = pgTable(
  "provider_accounts",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    provider: text("provider", { enum: ["anthropic", "openai", "google", "github", "other"] }).notNull(),
    /** Pointer only (env:AIDEV_SECRET_…, file:/run/secrets/…, or db:<uuid>), never the credential; NULL until set. */
    secretRef: text("secret_ref"),
    description: text("description"),
    licenseStatus: text("license_status", { enum: ["approved", "unverified", "prohibited"] })
      .notNull()
      .default("unverified"),
    licenseStatusChangedAt: ts("license_status_changed_at"),
    licenseStatusChangedByUserId: uuid("license_status_changed_by_user_id").references(() => users.id),
    monthlyBudgetUsd: numeric("monthly_budget_usd", { precision: 14, scale: 6 }),
    /**
     * GEM-2 (ADR-016 §3.2, migration 0061): `api` = the platform may call the provider with the account's key;
     * `assisted` = a person runs the tool on their own machine, so automated runs fail closed.
     */
    usageMode: text("usage_mode", { enum: ["api", "assisted"] }).notNull().default("api"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    archivedAt: ts("archived_at"),
  },
  (t) => [
    unique("provider_accounts_org_slug_unique").on(t.orgId, t.slug),
    unique("provider_accounts_id_org_unique").on(t.id, t.orgId),
    uniqueIndex("provider_accounts_secret_ref_unique_idx")
      .on(t.secretRef)
      .where(sql`${t.secretRef} IS NOT NULL`),
    check("provider_accounts_usage_mode_check", sql`${t.usageMode} IN ('api', 'assisted')`),
  ],
);

export const workers = pgTable(
  "workers",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    // "remote_coding" (migration 0046, D6-6a): runs are claimed only through the Worker API.
    // "sdk_agent" (migration 0057, ADR-013 §2.1): Agent SDK runs, claimed through the Worker API with a run token.
    type: text("type", { enum: ["mock", "remote_coding", "sdk_agent"] }).notNull(),
    workspacePath: text("workspace_path").notNull(),
    projectId: uuid("project_id"),
    enabled: boolean("enabled").notNull().default(true),
    description: text("description"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    archivedAt: ts("archived_at"),
  },
  (t) => [
    unique("workers_org_slug_unique").on(t.orgId, t.slug),
    unique("workers_id_org_unique").on(t.id, t.orgId),
    foreignKey({ name: "workers_project_same_org_fk", columns: [t.projectId, t.orgId], foreignColumns: [projects.id, projects.orgId] }),
  ],
);

/** Operator-granted (CLI) platform administrators: manage orgs, but get no access to data inside an org. */
export const platformAdmins = pgTable("platform_admins", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id),
  note: text("note"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const agents = pgTable(
  "agents",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    title: text("title"),
    model: text("model"),
    providerAccountId: uuid("provider_account_id"),
    reportsToAgentId: uuid("reports_to_agent_id"),
    enabled: boolean("enabled").notNull().default(true),
    description: text("description"),
    capabilities: text("capabilities")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    maxActiveTasks: integer("max_active_tasks").notNull().default(3),
    createdByUserId: uuid("created_by_user_id").references(() => users.id),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    archivedAt: ts("archived_at"),
  },
  (t) => [
    unique("agents_org_slug_unique").on(t.orgId, t.slug),
    unique("agents_id_org_unique").on(t.id, t.orgId),
    foreignKey({ name: "agents_provider_same_org_fk", columns: [t.providerAccountId, t.orgId], foreignColumns: [providerAccounts.id, providerAccounts.orgId] }),
    foreignKey({ name: "agents_manager_same_org_fk", columns: [t.reportsToAgentId, t.orgId], foreignColumns: [t.id, t.orgId] }),
    check("agents_capabilities_len_check", sql`cardinality(${t.capabilities}) <= 20`),
    check("agents_max_active_tasks_range", sql`${t.maxActiveTasks} >= 1 AND ${t.maxActiveTasks} <= 50`),
  ],
);

/**
 * P2-05B (migration 0071): append-only snapshots of agent configuration (never stores secret_ref).
 * Written by DB trigger on agents INSERT/UPDATE (IS DISTINCT FROM on config columns).
 */
export const agentConfigVersions = pgTable(
  "agent_config_versions",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    agentId: uuid("agent_id").notNull(),
    version: integer("version").notNull(),
    name: text("name").notNull(),
    title: text("title"),
    model: text("model"),
    providerAccountId: uuid("provider_account_id"),
    description: text("description"),
    capabilities: text("capabilities")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    maxActiveTasks: integer("max_active_tasks").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    unique("agent_config_versions_agent_version_unique").on(t.agentId, t.version),
    unique("agent_config_versions_id_org_unique").on(t.id, t.orgId),
    foreignKey({
      name: "agent_config_versions_agent_same_org_fk",
      columns: [t.agentId, t.orgId],
      foreignColumns: [agents.id, agents.orgId],
    }),
    foreignKey({
      name: "agent_config_versions_provider_same_org_fk",
      columns: [t.providerAccountId, t.orgId],
      foreignColumns: [providerAccounts.id, providerAccounts.orgId],
    }),
    index("agent_config_versions_org_agent_version_idx").on(t.orgId, t.agentId, t.version.desc()),
    check("agent_config_versions_capabilities_len_check", sql`cardinality(${t.capabilities}) <= 20`),
    check("agent_config_versions_max_active_tasks_range", sql`${t.maxActiveTasks} >= 1 AND ${t.maxActiveTasks} <= 50`),
  ],
);

export const milestones = pgTable(
  "milestones",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    projectId: uuid("project_id").notNull(),
    slug: text("slug").notNull(),
    title: text("title").notNull(),
    dueDate: date("due_date"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    archivedAt: ts("archived_at"),
  },
  (t) => [
    unique("milestones_project_slug_unique").on(t.projectId, t.slug),
    unique("milestones_id_org_unique").on(t.id, t.orgId),
    unique("milestones_id_project_unique").on(t.id, t.projectId),
    foreignKey({ name: "milestones_project_same_org_fk", columns: [t.projectId, t.orgId], foreignColumns: [projects.id, projects.orgId] }),
    index("milestones_org_project_idx").on(t.orgId, t.projectId),
  ],
);

export const epics = pgTable(
  "epics",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    projectId: uuid("project_id").notNull(),
    slug: text("slug").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    milestoneId: uuid("milestone_id"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    archivedAt: ts("archived_at"),
  },
  (t) => [
    unique("epics_project_slug_unique").on(t.projectId, t.slug),
    unique("epics_id_org_unique").on(t.id, t.orgId),
    unique("epics_id_project_unique").on(t.id, t.projectId),
    foreignKey({ name: "epics_project_same_org_fk", columns: [t.projectId, t.orgId], foreignColumns: [projects.id, projects.orgId] }),
    foreignKey({ name: "epics_milestone_same_project_fk", columns: [t.milestoneId, t.projectId], foreignColumns: [milestones.id, milestones.projectId] }),
    index("epics_org_project_idx").on(t.orgId, t.projectId),
  ],
);

export const sprints = pgTable(
  "sprints",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    projectId: uuid("project_id").notNull(),
    number: integer("number").notNull(),
    name: text("name").notNull(),
    startDate: date("start_date").notNull(),
    endDate: date("end_date").notNull(),
    status: text("status", { enum: ["PLANNED", "ACTIVE", "CLOSED"] })
      .notNull()
      .default("PLANNED"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("sprints_project_number_unique").on(t.projectId, t.number),
    unique("sprints_id_org_unique").on(t.id, t.orgId),
    unique("sprints_id_project_unique").on(t.id, t.projectId),
    foreignKey({ name: "sprints_project_same_org_fk", columns: [t.projectId, t.orgId], foreignColumns: [projects.id, projects.orgId] }),
    index("sprints_org_project_status_idx").on(t.orgId, t.projectId, t.status),
  ],
);

export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    projectId: uuid("project_id").notNull(),
    number: integer("number").notNull(),
    title: text("title").notNull(),
    /** Untrusted plain text; never rendered as HTML or treated as instructions. */
    description: text("description"),
    status: text("status", { enum: ["BACKLOG", "TODO", "IN_PROGRESS", "IN_REVIEW", "DONE", "CANCELLED"] })
      .notNull()
      .default("BACKLOG"),
    priority: text("priority", { enum: ["low", "medium", "high"] })
      .notNull()
      .default("medium"),
    agentId: uuid("agent_id"),
    cancelReason: text("cancel_reason"),
    contract: jsonb("contract"),
    contractApprovedAt: ts("contract_approved_at"),
    contractApprovedBy: uuid("contract_approved_by").references(() => users.id),
    contractApprovedSha256: text("contract_approved_sha256"),
    githubIssueRepoId: bigint("github_issue_repo_id", { mode: "number" }).references(() => githubRepositories.id),
    githubIssueNumber: integer("github_issue_number"),
    githubIssueUrl: text("github_issue_url"),
    githubIssueCreatedAt: ts("github_issue_created_at"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    epicId: uuid("epic_id"),
    sprintId: uuid("sprint_id"),
    requiredCapabilities: text("required_capabilities")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
  },
  (t) => [
    unique("tasks_project_number_unique").on(t.projectId, t.number),
    unique("tasks_id_org_unique").on(t.id, t.orgId),
    unique("tasks_id_project_org_unique").on(t.id, t.projectId, t.orgId),
    foreignKey({ name: "tasks_project_same_org_fk", columns: [t.projectId, t.orgId], foreignColumns: [projects.id, projects.orgId] }),
    foreignKey({ name: "tasks_agent_same_org_fk", columns: [t.agentId, t.orgId], foreignColumns: [agents.id, agents.orgId] }),
    foreignKey({ name: "tasks_epic_same_project_fk", columns: [t.epicId, t.projectId], foreignColumns: [epics.id, epics.projectId] }),
    foreignKey({ name: "tasks_sprint_same_project_fk", columns: [t.sprintId, t.projectId], foreignColumns: [sprints.id, sprints.projectId] }),
    check("tasks_required_capabilities_len_check", sql`cardinality(${t.requiredCapabilities}) <= 10`),
    check("tasks_contract_approved_sha256_check", sql`${t.contractApprovedSha256} IS NULL OR ${t.contractApprovedSha256} ~ '^[0-9a-f]{64}$'`),
    check(
      "tasks_contract_approval_group_check",
      sql`(${t.contractApprovedAt} IS NULL) = (${t.contractApprovedBy} IS NULL) AND (${t.contractApprovedAt} IS NULL) = (${t.contractApprovedSha256} IS NULL)`,
    ),
    check("tasks_github_issue_number_check", sql`${t.githubIssueNumber} IS NULL OR ${t.githubIssueNumber} > 0`),
    check(
      "tasks_github_issue_group_check",
      sql`(${t.githubIssueRepoId} IS NULL) = (${t.githubIssueNumber} IS NULL) AND (${t.githubIssueRepoId} IS NULL) = (${t.githubIssueUrl} IS NULL) AND (${t.githubIssueRepoId} IS NULL) = (${t.githubIssueCreatedAt} IS NULL)`,
    ),
    unique("tasks_github_issue_repo_number_unique").on(t.githubIssueRepoId, t.githubIssueNumber),
    index("tasks_org_project_status_idx").on(t.orgId, t.projectId, t.status),
  ],
);

export const runnerCredentials = pgTable(
  "runner_credentials",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    label: text("label").notNull(),
    tokenSha256: text("token_sha256").notNull().unique(),
    maxConcurrency: integer("max_concurrency").notNull(),
    createdByGithubUserId: bigint("created_by_github_user_id", { mode: "number" }).notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    expiresAt: ts("expires_at").notNull(),
    revokedAt: ts("revoked_at"),
  },
  (t) => [
    check(
      "runner_credentials_label_format",
      sql`char_length(${t.label}) >= 1 AND char_length(${t.label}) <= 100 AND ${t.label} ~ '^[A-Za-z0-9._:-]+$'`,
    ),
    check("runner_credentials_token_sha256_hex", sql`${t.tokenSha256} ~ '^[0-9a-f]{64}$'`),
    check("runner_credentials_max_concurrency_range", sql`${t.maxConcurrency} >= 1 AND ${t.maxConcurrency} <= 2`),
    index("runner_credentials_org_idx").on(t.orgId, t.createdAt),
  ],
);

export const workerInstances = pgTable(
  "worker_instances",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id").references(() => orgs.id),
    runnerCredentialId: uuid("runner_credential_id").references(() => runnerCredentials.id),
    label: text("label").notNull(),
    startedAt: ts("started_at").notNull().defaultNow(),
    lastHeartbeatAt: ts("last_heartbeat_at").notNull().defaultNow(),
    stoppedAt: ts("stopped_at"),
    maxConcurrency: integer("max_concurrency").notNull().default(1),
  },
  (t) => [
    check("worker_instances_label_format", sql`char_length(${t.label}) <= 100 AND ${t.label} ~ '^[A-Za-z0-9._:-]+$'`),
    check("worker_instances_max_concurrency_range", sql`${t.maxConcurrency} >= 1 AND ${t.maxConcurrency} <= 16`),
    index("worker_instances_org_idx").on(t.orgId),
    unique("worker_instances_id_org_unique").on(t.id, t.orgId),
  ],
);

export const agentRuns = pgTable(
  "agent_runs",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    taskId: uuid("task_id").notNull(),
    workerId: uuid("worker_id"),
    executionMode: text("execution_mode", { enum: ["worker", "assisted"] })
      .notNull()
      .default("worker"),
    assistedTool: text("assisted_tool", { enum: ["claude_code", "codex", "agy"] }),
    assistedPrUrl: text("assisted_pr_url"),
    status: text("status", { enum: ["QUEUED", "RUNNING", "SUCCEEDED", "FAILED", "CANCELLED", "INTERRUPTED"] })
      .notNull()
      .default("QUEUED"),
    attempt: integer("attempt").notNull().default(1),
    queuedAt: ts("queued_at").notNull().defaultNow(),
    startedAt: ts("started_at"),
    finishedAt: ts("finished_at"),
    outputSummary: text("output_summary"),
    log: text("log"),
    errorCode: text("error_code"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id),
    availableAt: ts("available_at").notNull().defaultNow(),
    claimToken: uuid("claim_token"),
    idempotencyKey: text("idempotency_key"),
    leaseOwner: uuid("lease_owner").references(() => workerInstances.id),
    leaseExpiresAt: ts("lease_expires_at"),
    retryOf: uuid("retry_of"),
    retryCount: integer("retry_count").notNull().default(0),
    deadLetteredAt: ts("dead_lettered_at"),
    deadLetterReason: text("dead_letter_reason", { enum: ["max_retries", "circuit_open"] }),
    fixReviewId: uuid("fix_review_id"),
    // SDK-2a (migration 0058, ADR-013 §2.5): set while a tool approval is pending; the run stays RUNNING.
    awaitingApprovalSince: ts("awaiting_approval_since"),
    // P2-05B (migration 0071): agent config version captured when the run transitions to RUNNING.
    agentConfigVersionId: uuid("agent_config_version_id"),
  },
  (t) => [
    unique("agent_runs_id_org_unique").on(t.id, t.orgId),
    unique("agent_runs_retry_of_unique").on(t.retryOf),
    foreignKey({ name: "agent_runs_task_same_org_fk", columns: [t.taskId, t.orgId], foreignColumns: [tasks.id, tasks.orgId] }),
    foreignKey({ name: "agent_runs_worker_same_org_fk", columns: [t.workerId, t.orgId], foreignColumns: [workers.id, workers.orgId] }),
    foreignKey({
      name: "agent_runs_retry_of_same_org_fk",
      columns: [t.retryOf, t.orgId],
      foreignColumns: [t.id, t.orgId],
    }),
    foreignKey({
      name: "agent_runs_fix_review_same_org_fk",
      columns: [t.fixReviewId, t.orgId],
      foreignColumns: [prReviews.id, prReviews.orgId],
    }),
    foreignKey({
      name: "agent_runs_agent_config_version_same_org_fk",
      columns: [t.agentConfigVersionId, t.orgId],
      foreignColumns: [agentConfigVersions.id, agentConfigVersions.orgId],
    }),
    uniqueIndex("agent_runs_active_or_succeeded_fix_review_uniq")
      .on(t.fixReviewId)
      .where(sql`${t.fixReviewId} IS NOT NULL AND ${t.status} IN ('QUEUED', 'RUNNING', 'SUCCEEDED')`),
    uniqueIndex("agent_runs_one_active_per_task_uniq")
      .on(t.taskId)
      .where(sql`${t.status} IN ('QUEUED', 'RUNNING')`),
    index("agent_runs_claim_idx").on(t.status, t.availableAt, t.queuedAt),
    index("agent_runs_org_task_idx").on(t.orgId, t.taskId, t.queuedAt),
    index("agent_runs_worker_active_idx").on(t.orgId, t.workerId, t.status),
    index("agent_runs_status_lease_expires_at_idx").on(t.status, t.leaseExpiresAt),
    check("agent_runs_idempotency_key_format", sql`${t.idempotencyKey} ~ '^[A-Za-z0-9_-]{8,100}$'`),
    check("agent_runs_retry_count_range", sql`${t.retryCount} BETWEEN 0 AND 3`),
    check("agent_runs_dead_letter_reason_check", sql`${t.deadLetterReason} IN ('max_retries', 'circuit_open')`),
    check("agent_runs_dead_letter_pair_check", sql`(${t.deadLetteredAt} IS NULL) = (${t.deadLetterReason} IS NULL)`),
    check("agent_runs_execution_mode_values_check", sql`${t.executionMode} IN ('worker', 'assisted')`),
    check("agent_runs_assisted_tool_check", sql`${t.assistedTool} IN ('claude_code', 'codex', 'agy')`),
    check(
      "agent_runs_assisted_pr_url_check",
      sql`${t.assistedPrUrl} IS NULL OR ${t.assistedPrUrl} ~ '^https://github\\.com/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+/pull/[1-9][0-9]*$'`,
    ),
    check(
      "agent_runs_execution_mode_check",
      sql`(${t.executionMode} = 'worker' AND ${t.workerId} IS NOT NULL AND ${t.assistedTool} IS NULL AND ${t.assistedPrUrl} IS NULL) OR (${t.executionMode} = 'assisted' AND ${t.workerId} IS NULL AND ${t.assistedTool} IS NOT NULL)`,
    ),
  ],
);

/**
 * SDK-1 (migration 0057, ADR-013 §2.2): LLM proxy run tokens. Only the SHA-256 is stored; the token expires with the
 * lease and a trigger on agent_runs revokes it when the run leaves RUNNING or loses its lease.
 */
export const runLlmTokens = pgTable(
  "run_llm_tokens",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    runId: uuid("run_id").notNull(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    workerInstanceId: uuid("worker_instance_id").notNull(),
    tokenSha256: text("token_sha256").notNull().unique(),
    expiresAt: ts("expires_at").notNull(),
    revokedAt: ts("revoked_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    check("run_llm_tokens_token_sha256_hex", sql`${t.tokenSha256} ~ '^[0-9a-f]{64}$'`),
    foreignKey({ name: "run_llm_tokens_run_same_org_fk", columns: [t.runId, t.orgId], foreignColumns: [agentRuns.id, agentRuns.orgId] }),
    foreignKey({
      name: "run_llm_tokens_instance_same_org_fk",
      columns: [t.workerInstanceId, t.orgId],
      foreignColumns: [workerInstances.id, workerInstances.orgId],
    }),
    uniqueIndex("run_llm_tokens_one_active_per_run").on(t.runId).where(sql`${t.revokedAt} IS NULL`),
  ],
);

/**
 * SDK-2a (migration 0058, ADR-013 §2.5): tool approvals requested by an sdk_agent run. Decided by a person
 * (maintainer of the run's project); pending rows expire after 30 minutes or when the run leaves RUNNING.
 */
export const runToolApprovals = pgTable(
  "run_tool_approvals",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    runId: uuid("run_id").notNull(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    tool: text("tool").notNull(),
    inputSummary: text("input_summary").notNull(),
    status: text("status", { enum: ["pending", "allowed", "denied", "expired"] }).notNull().default("pending"),
    requestedAt: ts("requested_at").notNull().defaultNow(),
    decidedByGithubUserId: bigint("decided_by_github_user_id", { mode: "number" }),
    decidedAt: ts("decided_at"),
    note: text("note"),
  },
  (t) => [
    foreignKey({ name: "run_tool_approvals_run_same_org_fk", columns: [t.runId, t.orgId], foreignColumns: [agentRuns.id, agentRuns.orgId] }),
    index("run_tool_approvals_pending_run_idx").on(t.runId, t.requestedAt).where(sql`${t.status} = 'pending'`),
    index("run_tool_approvals_pending_org_idx").on(t.orgId, t.requestedAt).where(sql`${t.status} = 'pending'`),
    index("run_tool_approvals_run_idx").on(t.runId, t.requestedAt),
  ],
);

/**
 * SDK-2a (migration 0058, ADR-013 §2.6): redacted events of an sdk_agent run. Append-only (trigger), except the
 * retention job; (run_id, seq) is the primary key so a resent event is ignored.
 */
export const runEvents = pgTable(
  "run_events",
  {
    runId: uuid("run_id").notNull(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    seq: integer("seq").notNull(),
    kind: text("kind", {
      enum: ["assistant_text", "tool_call", "tool_result", "approval_requested", "approval_decided", "cost", "turn", "finished"],
    }).notNull(),
    payloadRedacted: jsonb("payload_redacted").$type<Record<string, unknown>>().notNull(),
    truncated: boolean("truncated").notNull().default(false),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "run_events_pkey", columns: [t.runId, t.seq] }),
    foreignKey({ name: "run_events_run_same_org_fk", columns: [t.runId, t.orgId], foreignColumns: [agentRuns.id, agentRuns.orgId] }),
    index("run_events_org_created_idx").on(t.orgId, t.createdAt),
  ],
);

export const projectAssignments = pgTable(
  "project_assignments",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    projectId: uuid("project_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    access: text("access", { enum: ["read", "write"] }).notNull(),
    createdByUserId: uuid("created_by_user_id").references(() => users.id),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.userId] }),
    foreignKey({
      name: "project_assignments_project_same_org_fk",
      columns: [t.projectId, t.orgId],
      foreignColumns: [projects.id, projects.orgId],
    }),
    index("project_assignments_org_user_idx").on(t.orgId, t.userId),
    index("project_assignments_project_idx").on(t.projectId),
  ],
);

export const taskDependencies = pgTable(
  "task_dependencies",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    projectId: uuid("project_id").notNull(),
    taskId: uuid("task_id").notNull(),
    dependsOnTaskId: uuid("depends_on_task_id").notNull(),
    createdByUserId: uuid("created_by_user_id").references(() => users.id),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.taskId, t.dependsOnTaskId] }),
    check("task_dependencies_no_self_dep", sql`${t.taskId} <> ${t.dependsOnTaskId}`),
    foreignKey({
      name: "task_dependencies_task_same_project_fk",
      columns: [t.taskId, t.projectId, t.orgId],
      foreignColumns: [tasks.id, tasks.projectId, tasks.orgId],
    }),
    foreignKey({
      name: "task_dependencies_depends_on_same_project_fk",
      columns: [t.dependsOnTaskId, t.projectId, t.orgId],
      foreignColumns: [tasks.id, tasks.projectId, tasks.orgId],
    }),
    index("task_dependencies_org_project_task_idx").on(t.orgId, t.projectId, t.taskId),
    index("task_dependencies_org_project_depends_on_idx").on(t.orgId, t.projectId, t.dependsOnTaskId),
  ],
);

export const taskComments = pgTable(
  "task_comments",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    projectId: uuid("project_id").notNull(),
    taskId: uuid("task_id").notNull(),
    authorUserId: uuid("author_user_id").references(() => users.id),
    body: text("body").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    check("task_comments_body_check", sql`char_length(${t.body}) BETWEEN 1 AND 5000`),
    foreignKey({
      name: "task_comments_task_same_project_fk",
      columns: [t.taskId, t.projectId, t.orgId],
      foreignColumns: [tasks.id, tasks.projectId, tasks.orgId],
    }),
    index("task_comments_org_project_task_idx").on(t.orgId, t.projectId, t.taskId, t.createdAt),
    index("task_comments_author_idx").on(t.authorUserId),
  ],
);

export const worktreeLeases = pgTable(
  "worktree_leases",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    workerId: uuid("worker_id").notNull(),
    runId: uuid("run_id").notNull(),
    repoKey: text("repo_key").notNull(),
    path: text("path").notNull(),
    branch: text("branch").notNull(),
    acquiredAt: ts("acquired_at").notNull().defaultNow(),
    releasedAt: ts("released_at"),
  },
  (t) => [
    foreignKey({
      name: "worktree_leases_run_same_org_fk",
      columns: [t.runId, t.orgId],
      foreignColumns: [agentRuns.id, agentRuns.orgId],
    }),
    foreignKey({
      name: "worktree_leases_worker_same_org_fk",
      columns: [t.workerId, t.orgId],
      foreignColumns: [workers.id, workers.orgId],
    }),
    index("worktree_leases_org_run_idx").on(t.orgId, t.runId),
  ],
);

export const orgBudgets = pgTable(
  "org_budgets",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    provider: text("provider", { enum: ["anthropic", "openai", "google", "github", "other"] }).notNull(),
    monthlyBudgetUsdMicros: bigint("monthly_budget_usd_micros", { mode: "number" }).notNull(),
    timezone: text("timezone").notNull().default("Asia/Ho_Chi_Minh"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    updatedByGithubUserId: bigint("updated_by_github_user_id", { mode: "number" }),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.provider] })],
);

export const providerUsage = pgTable(
  "provider_usage",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id").notNull().references(() => orgs.id),
    provider: text("provider").notNull(),
    providerAccountId: uuid("provider_account_id"),
    model: text("model").notNull(),
    purpose: text("purpose").notNull(),
    status: text("status").notNull().default("reserved"),
    reservedUsdMicros: bigint("reserved_usd_micros", { mode: "number" }).notNull(),
    costUsdMicros: bigint("cost_usd_micros", { mode: "number" }),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    cacheReadTokens: integer("cache_read_tokens"),
    cacheWriteTokens: integer("cache_write_tokens"),
    requestId: text("request_id"),
    idempotencyKey: text("idempotency_key"),
    // SDK-1 (migration 0057): run the LLM proxy usage belongs to; the per-run cost cap sums by it.
    runId: uuid("run_id"),
    createdAt: ts("created_at").notNull().defaultNow(),
    finishedAt: ts("finished_at"),
  },
  (t) => [
    foreignKey({
      name: "provider_usage_run_same_org_fk",
      columns: [t.runId, t.orgId],
      foreignColumns: [agentRuns.id, agentRuns.orgId],
    }),
    index("provider_usage_run_idx").on(t.runId).where(sql`${t.runId} IS NOT NULL`),
    foreignKey({
      name: "provider_usage_provider_account_same_org_fk",
      columns: [t.providerAccountId, t.orgId],
      foreignColumns: [providerAccounts.id, providerAccounts.orgId],
    }),
    // GEM-2 (migration 0061): Gemini usage is recorded and budgeted next to Anthropic.
    check("provider_usage_provider_check", sql`${t.provider} IN ('anthropic', 'google')`),
    check("provider_usage_purpose_check", sql`${t.purpose} IN ('manager_plan', 'manager_review', 'coding_patch', 'pr_review', 'sdk_agent', 'docs_draft', 'support_answer')`),
    index("provider_usage_created_at_idx").on(t.createdAt),
    index("provider_usage_org_provider_created_at_idx").on(t.orgId, t.provider, t.createdAt),
    index("provider_usage_provider_account_created_at_idx")
      .on(t.providerAccountId, t.createdAt)
      .where(sql`${t.providerAccountId} IS NOT NULL`),
    uniqueIndex("provider_usage_org_idempotency_key_idx")
      .on(t.orgId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} IS NOT NULL`),
  ],
);

export const orgGithubInstallations = pgTable(
  "org_github_installations",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    installationId: bigint("installation_id", { mode: "number" }).notNull().unique(),
    accountLogin: text("account_login").notNull(),
    accountId: bigint("account_id", { mode: "number" }),
    createdByGithubUserId: bigint("created_by_github_user_id", { mode: "number" }).notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    revokedAt: ts("revoked_at"),
  },
  (t) => [
    check("org_github_installations_installation_id_check", sql`${t.installationId} > 0`),
    index("org_github_installations_org_idx").on(t.orgId, t.createdAt),
  ],
);

export const githubWebhookDeliveries = pgTable(
  "github_webhook_deliveries",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id").references(() => orgs.id),
    deliveryId: text("delivery_id").notNull().unique(),
    bodySha256: text("body_sha256").notNull().unique(),
    event: text("event").notNull(),
    action: text("action"),
    installationId: bigint("installation_id", { mode: "number" }),
    hookId: bigint("hook_id", { mode: "number" }),
    status: text("status", { enum: ["received", "ignored"] }).notNull(),
    payload: jsonb("payload").$type<Record<string, unknown> | null>(),
    receivedAt: ts("received_at").notNull().defaultNow(),
    processState: text("process_state", { enum: ["pending", "done", "skipped", "failed"] }).notNull(),
    processAttempts: integer("process_attempts").notNull().default(0),
    processedAt: ts("processed_at"),
    lastError: text("last_error"),
    nextAttemptAt: ts("next_attempt_at"),
  },
  (t) => [
    check("github_webhook_deliveries_body_sha256_check", sql`${t.bodySha256} ~ '^[0-9a-f]{64}$'`),
    check("github_webhook_deliveries_status_check", sql`${t.status} IN ('received', 'ignored')`),
    check("github_webhook_deliveries_process_state_check", sql`${t.processState} IN ('pending', 'done', 'skipped', 'failed')`),
    check("github_webhook_deliveries_process_attempts_check", sql`${t.processAttempts} >= 0`),
    check("github_webhook_deliveries_last_error_len_check", sql`${t.lastError} IS NULL OR char_length(${t.lastError}) <= 500`),
    index("github_webhook_deliveries_received_at_idx").on(t.receivedAt),
    index("github_webhook_deliveries_org_received_idx").on(t.orgId, t.receivedAt),
  ],
);

export const githubRepositories = pgTable("github_repositories", {
  id: bigint("id", { mode: "number" }).primaryKey(),
  installationId: bigint("installation_id", { mode: "number" }),
  fullName: text("full_name").notNull().unique(),
  private: boolean("private"),
  archived: boolean("archived"),
  defaultBranch: text("default_branch"),
  removedAt: ts("removed_at"),
  ghUpdatedAt: ts("gh_updated_at"),
  syncedAt: ts("synced_at").notNull().defaultNow(),
});

export const projectRepositories = pgTable(
  "project_repositories",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    projectId: uuid("project_id").notNull(),
    repoId: bigint("repo_id", { mode: "number" })
      .notNull()
      .references(() => githubRepositories.id),
    createdAt: ts("created_at").notNull().defaultNow(),
    createdByGithubUserId: bigint("created_by_github_user_id", { mode: "number" }),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.repoId] }),
    unique("project_repositories_org_id_repo_id_key").on(t.orgId, t.repoId),
    foreignKey({
      name: "project_repositories_project_same_org_fk",
      columns: [t.projectId, t.orgId],
      foreignColumns: [projects.id, projects.orgId],
    }),
  ],
);

export const githubPullRequests = pgTable(
  "github_pull_requests",
  {
    repoId: bigint("repo_id", { mode: "number" })
      .notNull()
      .references(() => githubRepositories.id),
    number: integer("number").notNull(),
    ghId: bigint("gh_id", { mode: "number" }).notNull(),
    title: text("title").notNull(),
    state: text("state", { enum: ["open", "closed"] }).notNull(),
    merged: boolean("merged").notNull().default(false),
    draft: boolean("draft").notNull().default(false),
    headRef: text("head_ref").notNull(),
    headSha: text("head_sha").notNull(),
    headRepoId: bigint("head_repo_id", { mode: "number" }),
    baseRef: text("base_ref").notNull(),
    baseSha: text("base_sha").notNull(),
    authorLogin: text("author_login"),
    htmlUrl: text("html_url"),
    ghUpdatedAt: ts("gh_updated_at").notNull(),
    syncedAt: ts("synced_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.repoId, t.number] }),
    check("github_pull_requests_number_check", sql`${t.number} > 0`),
    check("github_pull_requests_title_check", sql`char_length(${t.title}) <= 500`),
    check("github_pull_requests_state_check", sql`${t.state} IN ('open', 'closed')`),
    check("github_pull_requests_head_sha_check", sql`${t.headSha} ~ '^[0-9a-f]{40}$'`),
    check("github_pull_requests_base_sha_check", sql`${t.baseSha} ~ '^[0-9a-f]{40}$'`),
  ],
);

export const taskPullRequests = pgTable(
  "task_pull_requests",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    projectId: uuid("project_id").notNull(),
    taskId: uuid("task_id").notNull(),
    repoId: bigint("repo_id", { mode: "number" }).notNull(),
    prNumber: integer("pr_number").notNull(),
    matchedBy: text("matched_by", { enum: ["branch", "title"] }).notNull(),
    linkedAt: ts("linked_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.repoId, t.prNumber, t.orgId] }),
    foreignKey({
      name: "task_pull_requests_task_same_org_fk",
      columns: [t.taskId, t.orgId],
      foreignColumns: [tasks.id, tasks.orgId],
    }),
    foreignKey({
      name: "task_pull_requests_pr_fk",
      columns: [t.repoId, t.prNumber],
      foreignColumns: [githubPullRequests.repoId, githubPullRequests.number],
    }),
    foreignKey({
      name: "task_pull_requests_project_repo_fk",
      columns: [t.projectId, t.repoId],
      foreignColumns: [projectRepositories.projectId, projectRepositories.repoId],
    }),
    check("task_pull_requests_matched_by_check", sql`${t.matchedBy} IN ('branch', 'title')`),
    index("task_pull_requests_org_task_idx").on(t.orgId, t.taskId),
  ],
);

export const githubIssues = pgTable(
  "github_issues",
  {
    repoId: bigint("repo_id", { mode: "number" })
      .notNull()
      .references(() => githubRepositories.id),
    number: integer("number").notNull(),
    ghId: bigint("gh_id", { mode: "number" }).notNull(),
    title: text("title").notNull(),
    state: text("state", { enum: ["open", "closed"] }).notNull(),
    authorLogin: text("author_login"),
    htmlUrl: text("html_url"),
    ghUpdatedAt: ts("gh_updated_at").notNull(),
    syncedAt: ts("synced_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.repoId, t.number] }),
    check("github_issues_number_check", sql`${t.number} > 0`),
    check("github_issues_title_check", sql`char_length(${t.title}) <= 500`),
    check("github_issues_state_check", sql`${t.state} IN ('open', 'closed')`),
  ],
);

export const githubCheckRuns = pgTable(
  "github_check_runs",
  {
    id: bigint("id", { mode: "number" }).primaryKey(),
    repoId: bigint("repo_id", { mode: "number" })
      .notNull()
      .references(() => githubRepositories.id),
    headSha: text("head_sha").notNull(),
    name: text("name").notNull(),
    status: text("status", { enum: ["queued", "in_progress", "completed", "waiting", "requested", "pending"] }).notNull(),
    conclusion: text("conclusion"),
    appId: bigint("app_id", { mode: "number" }),
    appSlug: text("app_slug"),
    startedAt: ts("started_at"),
    completedAt: ts("completed_at"),
    syncedAt: ts("synced_at").notNull().defaultNow(),
  },
  (t) => [
    check("github_check_runs_head_sha_check", sql`${t.headSha} ~ '^[0-9a-f]{40}$'`),
    check("github_check_runs_status_check", sql`${t.status} IN ('queued', 'in_progress', 'completed', 'waiting', 'requested', 'pending')`),
    index("github_check_runs_repo_sha_idx").on(t.repoId, t.headSha),
  ],
);

export const githubCommitStatuses = pgTable(
  "github_commit_statuses",
  {
    id: bigint("id", { mode: "number" }).primaryKey(),
    repoId: bigint("repo_id", { mode: "number" })
      .notNull()
      .references(() => githubRepositories.id),
    sha: text("sha").notNull(),
    context: text("context").notNull(),
    state: text("state", { enum: ["error", "failure", "pending", "success"] }).notNull(),
    ghUpdatedAt: ts("gh_updated_at").notNull(),
    syncedAt: ts("synced_at").notNull().defaultNow(),
  },
  (t) => [
    check("github_commit_statuses_sha_check", sql`${t.sha} ~ '^[0-9a-f]{40}$'`),
    check("github_commit_statuses_state_check", sql`${t.state} IN ('error', 'failure', 'pending', 'success')`),
    index("github_commit_statuses_repo_sha_idx").on(t.repoId, t.sha),
  ],
);

export const prReviews = pgTable(
  "pr_reviews",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    projectId: uuid("project_id").notNull(),
    taskId: uuid("task_id").notNull(),
    repoId: bigint("repo_id", { mode: "number" }).notNull(),
    prNumber: integer("pr_number").notNull(),
    headSha: text("head_sha"),
    baseSha: text("base_sha"),
    status: text("status", { enum: ["queued", "running", "completed", "failed"] })
      .notNull()
      .default("queued"),
    verdict: text("verdict", { enum: ["PASS", "CHANGES_REQUIRED", "INCONCLUSIVE"] }),
    inconclusiveReason: text("inconclusive_reason"),
    findings: jsonb("findings").$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    acceptance: jsonb("acceptance").$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    summary: text("summary"),
    truncated: boolean("truncated").notNull().default(false),
    model: text("model"),
    providerUsageId: uuid("provider_usage_id"),
    requestedBy: uuid("requested_by")
      .notNull()
      .references(() => users.id),
    requestedAt: ts("requested_at").notNull().defaultNow(),
    startedAt: ts("started_at"),
    completedAt: ts("completed_at"),
    leaseExpiresAt: ts("lease_expires_at"),
    checkRunId: bigint("check_run_id", { mode: "number" }),
    checkRunUrl: text("check_run_url"),
    publishedAt: ts("published_at"),
    publishedBy: uuid("published_by").references(() => users.id),
  },
  (t) => [
    unique("pr_reviews_id_org_unique").on(t.id, t.orgId),
    check("pr_reviews_head_sha_check", sql`${t.headSha} IS NULL OR ${t.headSha} ~ '^[0-9a-f]{40}$'`),
    check("pr_reviews_base_sha_check", sql`${t.baseSha} IS NULL OR ${t.baseSha} ~ '^[0-9a-f]{40}$'`),
    check("pr_reviews_status_check", sql`${t.status} IN ('queued', 'running', 'completed', 'failed')`),
    check("pr_reviews_verdict_check", sql`${t.verdict} IS NULL OR ${t.verdict} IN ('PASS', 'CHANGES_REQUIRED', 'INCONCLUSIVE')`),
    check("pr_reviews_completed_iff_verdict", sql`(${t.status} = 'completed') = (${t.verdict} IS NOT NULL)`),
    check("pr_reviews_failed_has_reason", sql`${t.status} <> 'failed' OR ${t.inconclusiveReason} IS NOT NULL`),
    check("pr_reviews_check_run_id_check", sql`${t.checkRunId} IS NULL OR ${t.checkRunId} > 0`),
    check(
      "pr_reviews_publication_group_check",
      sql`(${t.checkRunId} IS NULL) = (${t.publishedAt} IS NULL) AND (${t.checkRunId} IS NULL) = (${t.publishedBy} IS NULL) AND (${t.checkRunId} IS NOT NULL OR ${t.checkRunUrl} IS NULL)`,
    ),
    check(
      "pr_reviews_published_requires_completed_check",
      sql`${t.checkRunId} IS NULL OR (${t.status} = 'completed' AND ${t.headSha} IS NOT NULL)`,
    ),
    foreignKey({
      name: "pr_reviews_task_same_org_fk",
      columns: [t.taskId, t.orgId],
      foreignColumns: [tasks.id, tasks.orgId],
    }),
    foreignKey({
      name: "pr_reviews_project_same_org_fk",
      columns: [t.projectId, t.orgId],
      foreignColumns: [projects.id, projects.orgId],
    }),
    foreignKey({
      name: "pr_reviews_pr_fk",
      columns: [t.repoId, t.prNumber],
      foreignColumns: [githubPullRequests.repoId, githubPullRequests.number],
    }),
    uniqueIndex("pr_reviews_active_pr_uniq")
      .on(t.repoId, t.prNumber)
      .where(sql`${t.status} IN ('queued', 'running')`),
    uniqueIndex("pr_reviews_repo_check_run_uniq")
      .on(t.repoId, t.checkRunId)
      .where(sql`${t.checkRunId} IS NOT NULL`),
    index("pr_reviews_org_task_requested_idx").on(t.orgId, t.taskId, t.requestedAt, t.id),
    index("pr_reviews_status_requested_idx").on(t.status, t.requestedAt, t.id),
  ],
);

export const fixLoopEscalations = pgTable(
  "fix_loop_escalations",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    taskId: uuid("task_id").notNull(),
    repoId: bigint("repo_id", { mode: "number" }).notNull(),
    prNumber: integer("pr_number").notNull(),
    reviewId: uuid("review_id").notNull(),
    escalatedAt: ts("escalated_at").notNull().defaultNow(),
    reason: text("reason", { enum: ["max_attempts", "review_inconclusive"] }).notNull(),
  },
  (t) => [
    check("fix_loop_escalations_reason_check", sql`${t.reason} IN ('max_attempts', 'review_inconclusive')`),
    foreignKey({
      name: "fix_loop_escalations_task_same_org_fk",
      columns: [t.taskId, t.orgId],
      foreignColumns: [tasks.id, tasks.orgId],
    }),
    foreignKey({
      name: "fix_loop_escalations_review_same_org_fk",
      columns: [t.reviewId, t.orgId],
      foreignColumns: [prReviews.id, prReviews.orgId],
    }),
    foreignKey({
      name: "fix_loop_escalations_pr_fk",
      columns: [t.repoId, t.prNumber],
      foreignColumns: [githubPullRequests.repoId, githubPullRequests.number],
    }),
    unique("fix_loop_escalations_task_pr_review_unique").on(t.taskId, t.repoId, t.prNumber, t.reviewId),
    index("fix_loop_escalations_org_task_pr_idx").on(t.orgId, t.taskId, t.repoId, t.prNumber, t.escalatedAt),
  ],
);

export const releaseManifests = pgTable(
  "release_manifests",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    projectId: uuid("project_id").notNull(),
    digest: text("digest").notNull(),
    targetSha: text("target_sha").notNull(),
    releaseVersion: text("release_version").notNull(),
    kind: text("kind", { enum: ["release_train", "emergency_hotfix"] }).notNull(),
    canonicalJson: text("canonical_json").notNull(),
    createdByGithubUserId: bigint("created_by_github_user_id", { mode: "number" }).notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    check("release_manifests_digest_check", sql`${t.digest} ~ '^sha256:[0-9a-f]{64}$'`),
    check("release_manifests_target_sha_check", sql`${t.targetSha} ~ '^[0-9a-f]{40}$'`),
    check("release_manifests_release_version_check", sql`${t.releaseVersion} ~ '^[0-9]+\\.[0-9]+\\.[0-9]+$'`),
    check("release_manifests_kind_check", sql`${t.kind} IN ('release_train', 'emergency_hotfix')`),
    check("release_manifests_canonical_json_len_check", sql`octet_length(${t.canonicalJson}) BETWEEN 1 AND 262144`),
    check("release_manifests_created_by_github_user_id_check", sql`${t.createdByGithubUserId} > 0`),
    foreignKey({
      name: "release_manifests_project_same_org_fk",
      columns: [t.projectId, t.orgId],
      foreignColumns: [projects.id, projects.orgId],
    }),
    unique("release_manifests_project_digest_unique").on(t.projectId, t.digest),
    unique("release_manifests_id_project_org_unique").on(t.id, t.projectId, t.orgId),
    index("release_manifests_org_project_created_idx").on(t.orgId, t.projectId, t.createdAt, t.id),
  ],
);

export const releaseApprovalVerifications = pgTable(
  "release_approval_verifications",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id").references(() => orgs.id),
    repoId: bigint("repo_id", { mode: "number" }).notNull(),
    commentId: bigint("comment_id", { mode: "number" }).notNull().unique(),
    state: text("state", {
      enum: ["pending", "running", "recorded", "rejected", "failed"],
    })
      .notNull()
      .default("pending"),
    reason: text("reason"),
    attempts: integer("attempts").notNull().default(0),
    leaseUntil: ts("lease_until"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    check("release_approval_verifications_repo_id_check", sql`${t.repoId} > 0`),
    check("release_approval_verifications_comment_id_check", sql`${t.commentId} > 0`),
    check(
      "release_approval_verifications_state_check",
      sql`${t.state} IN ('pending', 'running', 'recorded', 'rejected', 'failed')`,
    ),
    check(
      "release_approval_verifications_reason_len_check",
      sql`${t.reason} IS NULL OR char_length(${t.reason}) <= 64`,
    ),
    check("release_approval_verifications_attempts_check", sql`${t.attempts} >= 0`),
    index("release_approval_verifications_state_created_idx").on(t.state, t.createdAt, t.id),
  ],
);

export const releaseTrains = pgTable(
  "release_trains",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    projectId: uuid("project_id").notNull(),
    trainDate: date("train_date").notNull(),
    trainWindow: text("train_window").notNull().default("14:00"),
    state: text("state", { enum: ["open", "manifest_attached", "cancelled"] })
      .notNull()
      .default("open"),
    manifestId: uuid("manifest_id"),
    openedByGithubUserId: bigint("opened_by_github_user_id", { mode: "number" }).notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    check("release_trains_state_check", sql`${t.state} IN ('open', 'manifest_attached', 'cancelled')`),
    check(
      "release_trains_train_window_check",
      sql`${t.trainWindow} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`,
    ),
    check("release_trains_opened_by_github_user_id_check", sql`${t.openedByGithubUserId} > 0`),
    check(
      "release_trains_manifest_iff_attached",
      sql`(${t.state} = 'manifest_attached') = (${t.manifestId} IS NOT NULL)`,
    ),
    foreignKey({
      name: "release_trains_project_same_org_fk",
      columns: [t.projectId, t.orgId],
      foreignColumns: [projects.id, projects.orgId],
    }),
    foreignKey({
      name: "release_trains_manifest_same_project_fk",
      columns: [t.manifestId, t.projectId, t.orgId],
      foreignColumns: [releaseManifests.id, releaseManifests.projectId, releaseManifests.orgId],
    }),
    unique("release_trains_project_date_window_unique").on(t.projectId, t.trainDate, t.trainWindow),
    index("release_trains_org_project_date_idx").on(t.orgId, t.projectId, t.trainDate, t.id),
    index("release_trains_org_project_date_window_idx").on(
      t.orgId,
      t.projectId,
      t.trainDate,
      t.trainWindow,
      t.id,
    ),
  ],
);

export const hotfixes = pgTable(
  "hotfixes",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    projectId: uuid("project_id").notNull(),
    incidentId: text("incident_id").notNull(),
    severity: text("severity", { enum: ["SEV1", "SEV2"] }).notNull(),
    severityJustification: text("severity_justification").notNull(),
    branchName: text("branch_name"),
    state: text("state", {
      enum: [
        "INCIDENT_CONFIRMED",
        "HOTFIX_BRANCH",
        "TARGETED_TESTS",
        "SECURITY_QA_REVIEW",
        "AWAITING_SEPARATE_OWNER_APPROVAL",
        "PRODUCTION_DEPLOY",
        "HEALTHCHECK",
        "INCIDENT_POSTMORTEM",
        "CANCELLED",
      ],
    })
      .notNull()
      .default("INCIDENT_CONFIRMED"),
    manifestId: uuid("manifest_id"),
    openedByGithubUserId: bigint("opened_by_github_user_id", { mode: "number" }).notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    check("hotfixes_incident_id_check", sql`${t.incidentId} ~ '^INC-[0-9]{8}-[0-9]{3}$'`),
    check("hotfixes_severity_check", sql`${t.severity} IN ('SEV1', 'SEV2')`),
    check(
      "hotfixes_severity_justification_len_check",
      sql`char_length(btrim(${t.severityJustification})) BETWEEN 20 AND 2000`,
    ),
    check(
      "hotfixes_state_check",
      sql`${t.state} IN ('INCIDENT_CONFIRMED', 'HOTFIX_BRANCH', 'TARGETED_TESTS', 'SECURITY_QA_REVIEW', 'AWAITING_SEPARATE_OWNER_APPROVAL', 'PRODUCTION_DEPLOY', 'HEALTHCHECK', 'INCIDENT_POSTMORTEM', 'CANCELLED')`,
    ),
    check("hotfixes_opened_by_github_user_id_check", sql`${t.openedByGithubUserId} > 0`),
    check(
      "hotfixes_branch_format_check",
      sql`${t.branchName} IS NULL OR (${t.branchName} ~ '^hotfix/INC-[0-9]{8}-[0-9]{3}-[a-z0-9][a-z0-9-]{0,40}$' AND left(${t.branchName}, 23) = ('hotfix/' || ${t.incidentId}))`,
    ),
    check(
      "hotfixes_branch_iff_past_branch",
      sql`(${t.state} = 'INCIDENT_CONFIRMED' AND ${t.branchName} IS NULL) OR (${t.state} IN ('HOTFIX_BRANCH', 'TARGETED_TESTS', 'SECURITY_QA_REVIEW', 'AWAITING_SEPARATE_OWNER_APPROVAL', 'PRODUCTION_DEPLOY', 'HEALTHCHECK', 'INCIDENT_POSTMORTEM') AND ${t.branchName} IS NOT NULL) OR ${t.state} = 'CANCELLED'`,
    ),
    check(
      "hotfixes_manifest_required_from_approval",
      sql`${t.state} NOT IN ('AWAITING_SEPARATE_OWNER_APPROVAL', 'PRODUCTION_DEPLOY', 'HEALTHCHECK', 'INCIDENT_POSTMORTEM') OR ${t.manifestId} IS NOT NULL`,
    ),
    foreignKey({
      name: "hotfixes_project_same_org_fk",
      columns: [t.projectId, t.orgId],
      foreignColumns: [projects.id, projects.orgId],
    }),
    foreignKey({
      name: "hotfixes_manifest_same_project_fk",
      columns: [t.manifestId, t.projectId, t.orgId],
      foreignColumns: [releaseManifests.id, releaseManifests.projectId, releaseManifests.orgId],
    }),
    unique("hotfixes_project_incident_unique").on(t.projectId, t.incidentId),
    unique("hotfixes_id_project_org_unique").on(t.id, t.projectId, t.orgId),
    index("hotfixes_org_project_created_idx").on(t.orgId, t.projectId, t.createdAt, t.id),
  ],
);

export const hotfixEvents = pgTable(
  "hotfix_events",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    projectId: uuid("project_id").notNull(),
    hotfixId: uuid("hotfix_id").notNull(),
    fromState: text("from_state", {
      enum: [
        "INCIDENT_CONFIRMED",
        "HOTFIX_BRANCH",
        "TARGETED_TESTS",
        "SECURITY_QA_REVIEW",
        "AWAITING_SEPARATE_OWNER_APPROVAL",
        "PRODUCTION_DEPLOY",
        "HEALTHCHECK",
        "INCIDENT_POSTMORTEM",
        "CANCELLED",
      ],
    }),
    toState: text("to_state", {
      enum: [
        "INCIDENT_CONFIRMED",
        "HOTFIX_BRANCH",
        "TARGETED_TESTS",
        "SECURITY_QA_REVIEW",
        "AWAITING_SEPARATE_OWNER_APPROVAL",
        "PRODUCTION_DEPLOY",
        "HEALTHCHECK",
        "INCIDENT_POSTMORTEM",
        "CANCELLED",
      ],
    }).notNull(),
    actorGithubUserId: bigint("actor_github_user_id", { mode: "number" }).notNull(),
    evidence: jsonb("evidence").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    check(
      "hotfix_events_from_state_check",
      sql`${t.fromState} IS NULL OR ${t.fromState} IN ('INCIDENT_CONFIRMED', 'HOTFIX_BRANCH', 'TARGETED_TESTS', 'SECURITY_QA_REVIEW', 'AWAITING_SEPARATE_OWNER_APPROVAL', 'PRODUCTION_DEPLOY', 'HEALTHCHECK', 'INCIDENT_POSTMORTEM', 'CANCELLED')`,
    ),
    check(
      "hotfix_events_to_state_check",
      sql`${t.toState} IN ('INCIDENT_CONFIRMED', 'HOTFIX_BRANCH', 'TARGETED_TESTS', 'SECURITY_QA_REVIEW', 'AWAITING_SEPARATE_OWNER_APPROVAL', 'PRODUCTION_DEPLOY', 'HEALTHCHECK', 'INCIDENT_POSTMORTEM', 'CANCELLED')`,
    ),
    check("hotfix_events_actor_github_user_id_check", sql`${t.actorGithubUserId} > 0`),
    check("hotfix_events_evidence_object_check", sql`jsonb_typeof(${t.evidence}) = 'object'`),
    foreignKey({
      name: "hotfix_events_hotfix_same_project_fk",
      columns: [t.hotfixId, t.projectId, t.orgId],
      foreignColumns: [hotfixes.id, hotfixes.projectId, hotfixes.orgId],
    }),
    index("hotfix_events_hotfix_created_idx").on(t.orgId, t.projectId, t.hotfixId, t.createdAt, t.id),
  ],
);

export const notificationOutbox = pgTable(
  "notification_outbox",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id").references(() => orgs.id),
    channel: text("channel", { enum: ["email"] }).notNull(),
    eventKind: text("event_kind", {
      enum: [
        "release_approval_recorded",
        "release_approval_rejected",
        "hotfix_opened",
        "run_alert_firing",
        "daily_digest",
      ],
    }).notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    dedupeKey: text("dedupe_key"),
    state: text("state", { enum: ["pending", "sending", "sent", "failed"] })
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: ts("next_attempt_at").notNull().defaultNow(),
    leaseUntil: ts("lease_until"),
    lastErrorCode: text("last_error_code"),
    createdAt: ts("created_at").notNull().defaultNow(),
    sentAt: ts("sent_at"),
  },
  (t) => [
    check("notification_outbox_channel_check", sql`${t.channel} IN ('email')`),
    check(
      "notification_outbox_event_kind_check",
      sql`${t.eventKind} IN ('release_approval_recorded', 'release_approval_rejected', 'hotfix_opened', 'run_alert_firing', 'daily_digest')`,
    ),
    check("notification_outbox_payload_object_check", sql`jsonb_typeof(${t.payload}) = 'object'`),
    check(
      "notification_outbox_dedupe_key_len_check",
      sql`${t.dedupeKey} IS NULL OR char_length(${t.dedupeKey}) <= 200`,
    ),
    check("notification_outbox_state_check", sql`${t.state} IN ('pending', 'sending', 'sent', 'failed')`),
    check("notification_outbox_attempts_check", sql`${t.attempts} >= 0`),
    check(
      "notification_outbox_last_error_code_len_check",
      sql`${t.lastErrorCode} IS NULL OR char_length(${t.lastErrorCode}) <= 64`,
    ),
    uniqueIndex("notification_outbox_dedupe_key_uniq")
      .on(t.dedupeKey)
      .where(sql`${t.dedupeKey} IS NOT NULL`),
    index("notification_outbox_pending_idx").on(t.state, t.nextAttemptAt, t.createdAt, t.id),
    index("notification_outbox_lease_idx").on(t.state, t.leaseUntil),
    index("notification_outbox_org_created_idx").on(t.orgId, t.createdAt, t.id),
  ],
);

export const supportProducts = pgTable(
  "support_products",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    projectId: uuid("project_id").notNull(),
    productSlug: text("product_slug").notNull(),
    displayName: text("display_name").notNull(),
    status: text("status", { enum: ["active", "disabled", "archived"] })
      .notNull()
      .default("active"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("support_products_id_org_unique").on(t.id, t.orgId),
    unique("support_products_id_org_project_unique").on(t.id, t.orgId, t.projectId),
    unique("support_products_org_slug_unique").on(t.orgId, t.productSlug),
    unique("support_products_project_unique").on(t.projectId),
    foreignKey({
      name: "support_products_project_same_org_fk",
      columns: [t.projectId, t.orgId],
      foreignColumns: [projects.id, projects.orgId],
    }),
    index("support_products_org_created_idx").on(t.orgId, t.createdAt, t.id),
  ],
);

export const supportProductEnvironments = pgTable(
  "support_product_environments",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    productId: uuid("product_id").notNull(),
    environment: text("environment", { enum: ["staging", "production"] }).notNull(),
    allowedOrigins: text("allowed_origins").array().notNull(),
    publishableKeyId: text("publishable_key_id").notNull(),
    identityVerificationSecretRef: text("identity_verification_secret_ref").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("support_product_environments_id_org_unique").on(t.id, t.orgId),
    unique("support_product_environments_id_org_product_unique").on(t.id, t.orgId, t.productId),
    foreignKey({
      name: "support_product_environments_product_same_org_fk",
      columns: [t.productId, t.orgId],
      foreignColumns: [supportProducts.id, supportProducts.orgId],
    }),
    unique("support_product_environments_product_env_unique").on(t.productId, t.environment),
    unique("support_product_environments_pk_unique").on(t.publishableKeyId),
    index("support_product_environments_org_product_idx").on(t.orgId, t.productId),
  ],
);

export const supportProductConnectorConfigs = pgTable(
  "support_product_connector_configs",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    productId: uuid("product_id").notNull(),
    productEnvId: uuid("product_env_id").notNull(),
    provider: text("provider", { enum: ["sentry", "posthog"] }).notNull(),
    enabled: boolean("enabled").notNull().default(false),
    apiBaseUrl: text("api_base_url").notNull(),
    providerOrgSlug: text("provider_org_slug"),
    providerProjectRef: text("provider_project_ref").notNull(),
    providerEnvironment: text("provider_environment"),
    readTokenSecretRef: text("read_token_secret_ref").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("support_product_connector_configs_id_org_unique").on(t.id, t.orgId),
    unique("support_product_connector_configs_org_env_provider_unique").on(
      t.orgId,
      t.productEnvId,
      t.provider,
    ),
    foreignKey({
      name: "support_product_connector_configs_env_same_org_fk",
      columns: [t.productEnvId, t.orgId, t.productId],
      foreignColumns: [
        supportProductEnvironments.id,
        supportProductEnvironments.orgId,
        supportProductEnvironments.productId,
      ],
    }).onDelete("cascade"),
    index("support_product_connector_configs_org_product_idx").on(
      t.orgId,
      t.productId,
      t.productEnvId,
    ),
  ],
);

export const supportProductReleases = pgTable(
  "support_product_releases",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    projectId: uuid("project_id").notNull(),
    productId: uuid("product_id").notNull(),
    productEnvId: uuid("product_env_id").notNull(),
    releaseVersion: text("release_version").notNull(),
    targetSha: text("target_sha").notNull(),
    releaseManifestDigest: text("release_manifest_digest"),
    deployedAt: ts("deployed_at").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "support_product_releases_product_same_org_fk",
      columns: [t.productId, t.orgId, t.projectId],
      foreignColumns: [supportProducts.id, supportProducts.orgId, supportProducts.projectId],
    }),
    foreignKey({
      name: "support_product_releases_env_same_org_fk",
      columns: [t.productEnvId, t.orgId, t.productId],
      foreignColumns: [supportProductEnvironments.id, supportProductEnvironments.orgId, supportProductEnvironments.productId],
    }),
    unique("support_product_releases_env_version_unique").on(t.productEnvId, t.releaseVersion),
    unique("support_product_releases_id_org_project_unique").on(t.id, t.orgId, t.projectId),
    index("support_product_releases_env_deployed_idx").on(t.orgId, t.productEnvId, t.deployedAt, t.id),
  ],
);

export const supportTenants = pgTable(
  "support_tenants",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    productId: uuid("product_id").notNull(),
    externalTenantRef: text("external_tenant_ref").notNull(),
    status: text("status", { enum: ["active", "blocked"] })
      .notNull()
      .default("active"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "support_tenants_product_same_org_fk",
      columns: [t.productId, t.orgId],
      foreignColumns: [supportProducts.id, supportProducts.orgId],
    }),
    unique("support_tenants_product_ref_unique").on(t.productId, t.externalTenantRef),
    index("support_tenants_org_product_idx").on(t.orgId, t.productId),
  ],
);

export const supportTokenNonces = pgTable(
  "support_token_nonces",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    productEnvId: uuid("product_env_id").notNull(),
    nonce: text("nonce").notNull(),
    expiresAt: ts("expires_at").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.productEnvId, t.nonce] }),
    foreignKey({
      name: "support_token_nonces_env_same_org_fk",
      columns: [t.productEnvId, t.orgId],
      foreignColumns: [supportProductEnvironments.id, supportProductEnvironments.orgId],
    }),
    index("support_token_nonces_expires_idx").on(t.expiresAt),
  ],
);

export const supportConversations = pgTable(
  "support_conversations",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    projectId: uuid("project_id").notNull(),
    productEnvId: uuid("product_env_id").notNull(),
    tenantHash: text("tenant_hash"),
    subjectRef: text("subject_ref"),
    anonymous: boolean("anonymous").notNull(),
    releaseVersion: text("release_version"),
    releaseVersionUnverified: boolean("release_version_unverified").notNull().default(true),
    sdkVersion: text("sdk_version").notNull(),
    tokenHash: bytea("token_hash").notNull(),
    tokenExpiresAt: ts("token_expires_at").notNull(),
    status: text("status", { enum: ["open", "closed"] })
      .notNull()
      .default("open"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("support_conversations_id_org_unique").on(t.id, t.orgId),
    unique("support_conversations_token_hash_unique").on(t.tokenHash),
    foreignKey({
      name: "support_conversations_project_same_org_fk",
      columns: [t.projectId, t.orgId],
      foreignColumns: [projects.id, projects.orgId],
    }),
    foreignKey({
      name: "support_conversations_env_same_org_fk",
      columns: [t.productEnvId, t.orgId],
      foreignColumns: [supportProductEnvironments.id, supportProductEnvironments.orgId],
    }),
    index("support_conversations_continuity_idx")
      .on(t.orgId, t.productEnvId, t.tenantHash, t.subjectRef, t.status, t.updatedAt)
      .where(sql`${t.anonymous} = false`),
  ],
);

export const supportMessages = pgTable(
  "support_messages",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    conversationId: uuid("conversation_id").notNull(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    role: text("role", { enum: ["end_user", "system"] }).notNull(),
    body: text("body").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "support_messages_conversation_same_org_fk",
      columns: [t.conversationId, t.orgId],
      foreignColumns: [supportConversations.id, supportConversations.orgId],
    }),
    index("support_messages_conv_created_idx").on(t.orgId, t.conversationId, t.createdAt, t.id),
  ],
);

export const supportKbDocuments = pgTable(
  "support_kb_documents",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    productId: uuid("product_id").notNull(),
    docKey: text("doc_key").notNull(),
    revision: integer("revision").notNull(),
    title: text("title").notNull(),
    bodyMarkdown: text("body_markdown").notNull(),
    contentSha256: text("content_sha256").notNull(),
    status: text("status", { enum: ["draft", "approved", "archived"] })
      .notNull()
      .default("draft"),
    minReleaseVersion: text("min_release_version"),
    maxReleaseVersion: text("max_release_version"),
    createdBy: bigint("created_by", { mode: "number" }).notNull(),
    approvedBy: bigint("approved_by", { mode: "number" }),
    approvedAt: ts("approved_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
    searchTsv: tsvector("search_tsv"),
  },
  (t) => [
    foreignKey({
      name: "support_kb_documents_product_same_org_fk",
      columns: [t.productId, t.orgId],
      foreignColumns: [supportProducts.id, supportProducts.orgId],
    }),
    unique("support_kb_documents_product_key_rev_unique").on(t.productId, t.docKey, t.revision),
    index("support_kb_documents_org_product_status_idx").on(t.orgId, t.productId, t.status),
    index("support_kb_documents_org_product_key_rev_idx").on(t.orgId, t.productId, t.docKey, t.revision),
  ],
);

export const supportKbEditProposals = pgTable(
  "support_kb_edit_proposals",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    productId: uuid("product_id").notNull(),
    product: text("product").notNull(),
    ticketId: uuid("ticket_id").notNull(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => supportKbDocuments.id),
    baseRevision: integer("base_revision").notNull(),
    baseContentSha256: text("base_content_sha256").notNull(),
    changeKind: text("change_kind", {
      enum: ["missing_step", "outdated_step", "unclear", "wrong_version"],
    }).notNull(),
    reviewerNotes: jsonb("reviewer_notes").$type<string[]>().notNull(),
    checks: jsonb("checks").$type<Record<string, boolean>>().notNull(),
    warnings: jsonb("warnings").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    untrustedFeedbackExcerpt: text("untrusted_feedback_excerpt").notNull(),
    status: text("status", { enum: ["pending", "approved", "rejected"] })
      .notNull()
      .default("pending"),
    createdByGithubUserId: bigint("created_by_github_user_id", { mode: "number" }).notNull(),
    reviewedByGithubUserId: bigint("reviewed_by_github_user_id", { mode: "number" }),
    reviewedAt: ts("reviewed_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "support_kb_edit_proposals_product_same_org_fk",
      columns: [t.productId, t.orgId],
      foreignColumns: [supportProducts.id, supportProducts.orgId],
    }),
    foreignKey({
      name: "support_kb_edit_proposals_ticket_same_org_fk",
      columns: [t.ticketId, t.orgId],
      foreignColumns: [supportTickets.id, supportTickets.orgId],
    }),
    index("support_kb_edit_proposals_org_product_status_idx").on(
      t.orgId,
      t.productId,
      t.status,
      t.createdAt,
    ),
    index("support_kb_edit_proposals_org_ticket_idx").on(t.orgId, t.ticketId, t.createdAt),
  ],
);

export const supportTickets = pgTable(
  "support_tickets",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    projectId: uuid("project_id").notNull(),
    productId: uuid("product_id").notNull(),
    productEnvId: uuid("product_env_id").notNull(),
    conversationId: uuid("conversation_id").notNull(),
    tenantHash: text("tenant_hash").notNull(),
    endUserRef: text("end_user_ref").notNull(),
    releaseVersion: text("release_version"),
    releaseVersionUnverified: boolean("release_version_unverified").notNull().default(true),
    kind: text("kind", { enum: ["bug", "question", "feature"] }).notNull(),
    title: text("title").notNull(),
    description: text("description").notNull(),
    evidence: jsonb("evidence").$type<Record<string, unknown> | null>(),
    evidenceConsent: boolean("evidence_consent").notNull().default(false),
    consentAt: ts("consent_at"),
    status: text("status", { enum: ["open", "triaged", "closed"] })
      .notNull()
      .default("open"),
    createdAt: ts("created_at").notNull().defaultNow(),
    // Set/cleared by trigger support_tickets_maintain_closed_at (migration 0045).
    closedAt: ts("closed_at"),
  },
  (t) => [
    foreignKey({
      name: "support_tickets_product_same_org_fk",
      columns: [t.productId, t.orgId, t.projectId],
      foreignColumns: [supportProducts.id, supportProducts.orgId, supportProducts.projectId],
    }),
    foreignKey({
      name: "support_tickets_env_same_org_fk",
      columns: [t.productEnvId, t.orgId, t.productId],
      foreignColumns: [supportProductEnvironments.id, supportProductEnvironments.orgId, supportProductEnvironments.productId],
    }),
    foreignKey({
      name: "support_tickets_conversation_same_org_fk",
      columns: [t.conversationId, t.orgId],
      foreignColumns: [supportConversations.id, supportConversations.orgId],
    }),
    check("support_tickets_evidence_consent_check", sql`${t.evidence} IS NULL OR ${t.evidenceConsent} = true`),
    check(
      "support_tickets_evidence_size_check",
      sql`${t.evidence} IS NULL OR octet_length(${t.evidence}::text) <= 65536`,
    ),
    index("support_tickets_org_product_status_created_idx").on(t.orgId, t.productId, t.status, t.createdAt),
    check("support_tickets_closed_at_check", sql`(${t.status} = 'closed') = (${t.closedAt} IS NOT NULL)`),
    index("support_tickets_closed_at_idx").on(t.closedAt).where(sql`${t.status} = 'closed'`),
    index("support_tickets_embed_owner_created_idx").on(
      t.orgId,
      t.productEnvId,
      t.tenantHash,
      t.endUserRef,
      t.createdAt,
    ),
    unique("support_tickets_id_org_unique").on(t.id, t.orgId),
    unique("support_tickets_id_org_product_unique").on(t.id, t.orgId, t.productId),
    unique("support_tickets_id_org_project_unique").on(t.id, t.orgId, t.projectId),
  ],
);

export const supportTicketDuplicateLinks = pgTable(
  "support_ticket_duplicate_links",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    productId: uuid("product_id").notNull(),
    ticketId: uuid("ticket_id").notNull(),
    duplicateOfTicketId: uuid("duplicate_of_ticket_id").notNull(),
    linkedByGithubUserId: bigint("linked_by_github_user_id", { mode: "number" }).notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    unique("support_ticket_duplicate_links_org_ticket_unique").on(t.orgId, t.ticketId),
    check("support_ticket_duplicate_links_no_self_link", sql`${t.ticketId} <> ${t.duplicateOfTicketId}`),
    foreignKey({
      name: "support_ticket_duplicate_links_ticket_same_org_product_fk",
      columns: [t.ticketId, t.orgId, t.productId],
      foreignColumns: [supportTickets.id, supportTickets.orgId, supportTickets.productId],
    }).onDelete("cascade"),
    foreignKey({
      name: "support_ticket_duplicate_links_target_same_org_product_fk",
      columns: [t.duplicateOfTicketId, t.orgId, t.productId],
      foreignColumns: [supportTickets.id, supportTickets.orgId, supportTickets.productId],
    }).onDelete("cascade"),
    index("support_ticket_duplicate_links_org_target_idx").on(
      t.orgId,
      t.duplicateOfTicketId,
      t.createdAt,
      t.id,
    ),
  ],
);

export const supportTicketEvidenceLinks = pgTable(
  "support_ticket_evidence_links",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    productId: uuid("product_id").notNull(),
    productEnvId: uuid("product_env_id").notNull(),
    ticketId: uuid("ticket_id").notNull(),
    provider: text("provider", { enum: ["sentry", "posthog"] }).notNull(),
    externalRefId: text("external_ref_id").notNull(),
    externalUrl: text("external_url"),
    summaryRedacted: text("summary_redacted"),
    metadataRedacted: jsonb("metadata_redacted").$type<Record<string, unknown> | null>(),
    fetchStatus: text("fetch_status", {
      enum: ["linked", "failed", "scope_mismatch", "not_found"],
    }).notNull(),
    lastErrorCode: text("last_error_code"),
    fetchedByUserId: uuid("fetched_by_user_id")
      .notNull()
      .references(() => users.id),
    fetchedByGithubUserId: bigint("fetched_by_github_user_id", { mode: "number" }).notNull(),
    fetchedAt: ts("fetched_at").notNull().defaultNow(),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "support_ticket_evidence_links_ticket_same_org_product_fk",
      columns: [t.ticketId, t.orgId, t.productId],
      foreignColumns: [supportTickets.id, supportTickets.orgId, supportTickets.productId],
    }).onDelete("cascade"),
    foreignKey({
      name: "support_ticket_evidence_links_env_same_org_product_fk",
      columns: [t.productEnvId, t.orgId, t.productId],
      foreignColumns: [
        supportProductEnvironments.id,
        supportProductEnvironments.orgId,
        supportProductEnvironments.productId,
      ],
    }),
    unique("support_ticket_evidence_links_idempotency_unique").on(
      t.orgId,
      t.ticketId,
      t.provider,
      t.externalRefId,
    ),
    index("support_ticket_evidence_links_org_ticket_created_idx").on(
      t.orgId,
      t.ticketId,
      t.createdAt,
      t.id,
    ),
  ],
);

export const supportTicketTaskLinks = pgTable(
  "support_ticket_task_links",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    ticketId: uuid("ticket_id").notNull(),
    taskId: uuid("task_id").notNull(),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    unique("support_ticket_task_links_org_ticket_unique").on(t.orgId, t.ticketId),
    foreignKey({
      name: "support_ticket_task_links_ticket_same_org_fk",
      columns: [t.ticketId, t.orgId],
      foreignColumns: [supportTickets.id, supportTickets.orgId],
    }),
    foreignKey({
      name: "support_ticket_task_links_task_same_org_fk",
      columns: [t.taskId, t.orgId],
      foreignColumns: [tasks.id, tasks.orgId],
    }),
    index("support_ticket_task_links_org_task_idx").on(t.orgId, t.taskId),
  ],
);

export const supportTicketHotfixLinks = pgTable(
  "support_ticket_hotfix_links",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    ticketId: uuid("ticket_id").notNull(),
    hotfixId: uuid("hotfix_id").notNull(),
    projectId: uuid("project_id").notNull(),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    unique("support_ticket_hotfix_links_org_ticket_unique").on(t.orgId, t.ticketId),
    foreignKey({
      name: "support_ticket_hotfix_links_ticket_same_org_fk",
      columns: [t.ticketId, t.orgId],
      foreignColumns: [supportTickets.id, supportTickets.orgId],
    }),
    foreignKey({
      name: "support_ticket_hotfix_links_hotfix_same_project_org_fk",
      columns: [t.hotfixId, t.projectId, t.orgId],
      foreignColumns: [hotfixes.id, hotfixes.projectId, hotfixes.orgId],
    }),
    index("support_ticket_hotfix_links_org_hotfix_idx").on(t.orgId, t.hotfixId),
  ],
);

export const supportTicketSeverityDecisions = pgTable(
  "support_ticket_severity_decisions",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    ticketId: uuid("ticket_id").notNull(),
    suggestedSeverity: text("suggested_severity").notNull(),
    selectedSeverity: text("selected_severity").notNull(),
    overridden: boolean("overridden").notNull(),
    reason: text("reason").notNull(),
    decidedByUserId: uuid("decided_by_user_id")
      .notNull()
      .references(() => users.id),
    decidedByGithubUserId: bigint("decided_by_github_user_id", { mode: "number" }).notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "support_ticket_severity_decisions_ticket_same_org_fk",
      columns: [t.ticketId, t.orgId],
      foreignColumns: [supportTickets.id, supportTickets.orgId],
    }).onDelete("cascade"),
    index("support_ticket_severity_decisions_org_ticket_created_idx").on(
      t.orgId,
      t.ticketId,
      t.createdAt,
      t.id,
    ),
  ],
);

export const supportTicketFixVerifications = pgTable(
  "support_ticket_fix_verifications",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    seq: bigint("seq", { mode: "number" }).notNull().generatedAlwaysAsIdentity().unique(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    ticketId: uuid("ticket_id").notNull(),
    projectId: uuid("project_id").notNull(),
    outcome: text("outcome", { enum: ["fixed", "not_fixed"] }).notNull(),
    productReleaseId: uuid("product_release_id"),
    deploymentRecordId: uuid("deployment_record_id"),
    method: text("method", { enum: ["uat", "smoke", "user_confirmed"] }),
    reason: text("reason"),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "support_ticket_fix_verifications_ticket_same_org_project_fk",
      columns: [t.ticketId, t.orgId, t.projectId],
      foreignColumns: [supportTickets.id, supportTickets.orgId, supportTickets.projectId],
    }).onDelete("cascade"),
    foreignKey({
      name: "support_ticket_fix_verifications_release_same_org_project_fk",
      columns: [t.productReleaseId, t.orgId, t.projectId],
      foreignColumns: [
        supportProductReleases.id,
        supportProductReleases.orgId,
        supportProductReleases.projectId,
      ],
    }),
    foreignKey({
      name: "support_ticket_fix_verifications_deployment_same_org_project_fk",
      columns: [t.deploymentRecordId, t.orgId, t.projectId],
      foreignColumns: [deploymentRecords.id, deploymentRecords.orgId, deploymentRecords.projectId],
    }),
    index("support_ticket_fix_verifications_org_ticket_seq_idx").on(
      t.orgId,
      t.ticketId,
      t.seq.desc(),
    ),
  ],
);

export const runPatchProposals = pgTable(
  "run_patch_proposals",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    runId: uuid("run_id").notNull(),
    summary: text("summary").notNull(),
    patch: text("patch").notNull(),
    touchedPaths: text("touched_paths").array().notNull(),
    notes: text("notes").array().notNull(),
    redacted: boolean("redacted").notNull().default(false),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "run_patch_proposals_run_same_org_fk",
      columns: [t.runId, t.orgId],
      foreignColumns: [agentRuns.id, agentRuns.orgId],
    }),
    index("run_patch_proposals_org_run_created_idx").on(t.orgId, t.runId, t.createdAt, t.id),
  ],
);

export const providerSecrets = pgTable(
  "provider_secrets",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    providerAccountId: uuid("provider_account_id").notNull(),
    ciphertext: bytea("ciphertext").notNull(),
    nonce: bytea("nonce").notNull(),
    authTag: bytea("auth_tag").notNull(),
    wrappedDek: bytea("wrapped_dek").notNull(),
    kekVersion: integer("kek_version").notNull(),
    keyHint: text("key_hint").notNull(),
    createdByGithubUserId: bigint("created_by_github_user_id", { mode: "number" }).notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    rotatedAt: ts("rotated_at"),
  },
  (t) => [
    unique("provider_secrets_account_unique").on(t.providerAccountId),
    unique("provider_secrets_id_org_unique").on(t.id, t.orgId),
    foreignKey({
      name: "provider_secrets_account_same_org_fk",
      columns: [t.providerAccountId, t.orgId],
      foreignColumns: [providerAccounts.id, providerAccounts.orgId],
    }),
    index("provider_secrets_org_kek_idx").on(t.orgId, t.kekVersion),
  ],
);

export const docsDrafts = pgTable(
  "docs_drafts",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    projectId: uuid("project_id").notNull(),
    releaseVersion: text("release_version").notNull(),
    targetSha: text("target_sha").notNull(),
    state: text("state", { enum: ["DRAFT", "REVIEWED", "PUBLISHED"] })
      .notNull()
      .default("DRAFT"),
    content: jsonb("content").$type<Record<string, unknown>>().notNull(),
    model: text("model").notNull(),
    usageId: uuid("usage_id"),
    contentTruncated: boolean("content_truncated").notNull().default(false),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    releaseManifestDigest: text("release_manifest_digest"),
    editorUserIds: uuid("editor_user_ids").array().notNull().default(sql`'{}'`),
    reviewedDigest: text("reviewed_digest"),
    reviewedBy: uuid("reviewed_by").references(() => users.id),
    reviewedAt: ts("reviewed_at"),
  },
  (t) => [
    check("docs_drafts_reviewed_digest_check", sql`${t.reviewedDigest} ~ '^sha256:[0-9a-f]{64}$'`),
    check(
      "docs_drafts_review_complete_check",
      sql`(${t.reviewedDigest} IS NULL AND ${t.reviewedBy} IS NULL AND ${t.reviewedAt} IS NULL) OR (${t.reviewedDigest} IS NOT NULL AND ${t.reviewedBy} IS NOT NULL AND ${t.reviewedAt} IS NOT NULL AND ${t.releaseManifestDigest} IS NOT NULL AND ${t.state} <> 'DRAFT')`,
    ),
    check("docs_drafts_editors_no_null_check", sql`array_position(${t.editorUserIds}, NULL) IS NULL`),
    check(
      "docs_drafts_reviewer_not_author_check",
      sql`${t.reviewedBy} IS NULL OR (${t.reviewedBy} <> ${t.createdBy} AND ${t.reviewedBy} <> ALL (${t.editorUserIds}))`,
    ),
    unique("docs_drafts_id_project_org_unique").on(t.id, t.projectId, t.orgId),
    foreignKey({
      name: "docs_drafts_release_manifest_fk",
      columns: [t.projectId, t.releaseManifestDigest],
      foreignColumns: [releaseManifests.projectId, releaseManifests.digest],
    }),
    foreignKey({
      name: "docs_drafts_project_same_org_fk",
      columns: [t.projectId, t.orgId],
      foreignColumns: [projects.id, projects.orgId],
    }),
    index("docs_drafts_org_project_created_idx").on(t.orgId, t.projectId, t.createdAt, t.id),
  ],
);

/** P9-05C: append-only record of each published document (trigger `forbid_mutation`). */
export const docsPublications = pgTable(
  "docs_publications",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    projectId: uuid("project_id").notNull(),
    draftId: uuid("draft_id").notNull(),
    releaseVersion: text("release_version").notNull(),
    version: integer("version").notNull(),
    contentDigest: text("content_digest").notNull(),
    releaseManifestDigest: text("release_manifest_digest").notNull(),
    targetSha: text("target_sha").notNull(),
    authorUserIds: uuid("author_user_ids").array().notNull(),
    reviewerUserId: uuid("reviewer_user_id")
      .notNull()
      .references(() => users.id),
    reviewedAt: ts("reviewed_at").notNull(),
    publisherUserId: uuid("publisher_user_id")
      .notNull()
      .references(() => users.id),
    publishedAt: ts("published_at").notNull().defaultNow(),
  },
  (t) => [
    check("docs_publications_release_version_check", sql`${t.releaseVersion} ~ '^[0-9]+\\.[0-9]+\\.[0-9]+$'`),
    check("docs_publications_version_check", sql`${t.version} > 0`),
    check("docs_publications_content_digest_check", sql`${t.contentDigest} ~ '^sha256:[0-9a-f]{64}$'`),
    check("docs_publications_target_sha_check", sql`${t.targetSha} ~ '^[0-9a-f]{40}$'`),
    check(
      "docs_publications_authors_check",
      sql`cardinality(${t.authorUserIds}) > 0 AND array_position(${t.authorUserIds}, NULL) IS NULL`,
    ),
    check("docs_publications_reviewer_not_author_check", sql`${t.reviewerUserId} <> ALL (${t.authorUserIds})`),
    check("docs_publications_publisher_not_author_check", sql`${t.publisherUserId} <> ALL (${t.authorUserIds})`),
    foreignKey({
      name: "docs_publications_draft_same_project_fk",
      columns: [t.draftId, t.projectId, t.orgId],
      foreignColumns: [docsDrafts.id, docsDrafts.projectId, docsDrafts.orgId],
    }),
    foreignKey({
      name: "docs_publications_release_manifest_fk",
      columns: [t.projectId, t.releaseManifestDigest],
      foreignColumns: [releaseManifests.projectId, releaseManifests.digest],
    }),
    unique("docs_publications_draft_unique").on(t.draftId),
    unique("docs_publications_release_version_unique").on(t.projectId, t.releaseVersion, t.version),
    index("docs_publications_org_project_published_idx").on(t.orgId, t.projectId, t.publishedAt, t.id),
  ],
);

/** DEPLOY-REC-1: append-only by trigger. Only the newest row (highest seq) of a project can be the live release. */
export const deploymentRecords = pgTable(
  "deployment_records",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    seq: bigint("seq", { mode: "number" }).notNull().generatedAlwaysAsIdentity().unique(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    projectId: uuid("project_id").notNull(),
    kind: text("kind", { enum: ["deployed", "withdrawn"] }).notNull(),
    releaseManifestDigest: text("release_manifest_digest"),
    targetSha: text("target_sha"),
    apiImage: text("api_image"),
    webImage: text("web_image"),
    pipelineRunId: text("pipeline_run_id"),
    approvalReceiptId: uuid("approval_receipt_id"),
    /** audit_events.id of the passed gate check; no foreign key on purpose. */
    gateCheckId: bigint("gate_check_id", { mode: "number" }).unique(),
    healthOutcome: text("health_outcome", { enum: ["passed"] }),
    smokeOutcome: text("smoke_outcome", { enum: ["passed"] }),
    publicSmokeOutcome: text("public_smoke_outcome", { enum: ["passed", "skipped", "not_configured"] }),
    deployedAt: ts("deployed_at"),
    withdrawnReason: text("withdrawn_reason", { enum: ["rollback", "manual_release", "other"] }),
    actorGithubUserId: bigint("actor_github_user_id", { mode: "number" }),
    recordedAt: ts("recorded_at").notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "deployment_records_project_same_org_fk",
      columns: [t.projectId, t.orgId],
      foreignColumns: [projects.id, projects.orgId],
    }),
    foreignKey({
      name: "deployment_records_release_manifest_fk",
      columns: [t.projectId, t.releaseManifestDigest],
      foreignColumns: [releaseManifests.projectId, releaseManifests.digest],
    }),
    foreignKey({
      name: "deployment_records_receipt_same_project_fk",
      columns: [t.approvalReceiptId, t.projectId, t.orgId],
      foreignColumns: [releaseApprovals.id, releaseApprovals.projectId, releaseApprovals.orgId],
    }),
    unique("deployment_records_id_org_project_unique").on(t.id, t.orgId, t.projectId),
    index("deployment_records_org_project_seq_idx").on(t.orgId, t.projectId, t.seq.desc()),
  ],
);

export const allTables = {
  agent_config_versions: agentConfigVersions,
  agent_runs: agentRuns,
  agents,
  audit_events: auditEvents,
  audit_seals: auditSeals,
  deployment_records: deploymentRecords,
  docs_drafts: docsDrafts,
  docs_publications: docsPublications,
  epics,
  fix_loop_escalations: fixLoopEscalations,
  github_check_runs: githubCheckRuns,
  github_commit_statuses: githubCommitStatuses,
  github_issues: githubIssues,
  github_pull_requests: githubPullRequests,
  github_repositories: githubRepositories,
  github_webhook_deliveries: githubWebhookDeliveries,
  org_github_installations: orgGithubInstallations,
  hotfix_events: hotfixEvents,
  hotfixes,
  milestones,
  notification_outbox: notificationOutbox,
  oauth_login_states: oauthLoginStates,
  org_budgets: orgBudgets,
  orgs,
  platform_admins: platformAdmins,
  pr_reviews: prReviews,
  project_assignments: projectAssignments,
  project_repositories: projectRepositories,
  projects,
  provider_accounts: providerAccounts,
  provider_secrets: providerSecrets,
  provider_usage: providerUsage,
  rate_limit_hits: rateLimitHits,
  release_approval_verifications: releaseApprovalVerifications,
  release_approvals: releaseApprovals,
  release_manifests: releaseManifests,
  release_trains: releaseTrains,
  role_bindings: roleBindings,
  roles,
  run_events: runEvents,
  run_llm_tokens: runLlmTokens,
  run_patch_proposals: runPatchProposals,
  run_tool_approvals: runToolApprovals,
  runner_credentials: runnerCredentials,
  sessions,
  sprints,
  support_conversations: supportConversations,
  support_kb_documents: supportKbDocuments,
  support_kb_edit_proposals: supportKbEditProposals,
  support_messages: supportMessages,
  support_product_connector_configs: supportProductConnectorConfigs,
  support_product_environments: supportProductEnvironments,
  support_product_releases: supportProductReleases,
  support_products: supportProducts,
  support_tenants: supportTenants,
  support_ticket_duplicate_links: supportTicketDuplicateLinks,
  support_ticket_evidence_links: supportTicketEvidenceLinks,
  support_ticket_fix_verifications: supportTicketFixVerifications,
  support_ticket_hotfix_links: supportTicketHotfixLinks,
  support_ticket_task_links: supportTicketTaskLinks,
  support_ticket_severity_decisions: supportTicketSeverityDecisions,
  support_tickets: supportTickets,
  support_token_nonces: supportTokenNonces,
  task_comments: taskComments,
  task_dependencies: taskDependencies,
  task_pull_requests: taskPullRequests,
  tasks,
  user_allowlist: userAllowlist,
  users,
  webauthn_challenges: webauthnChallenges,
  webauthn_credentials: webauthnCredentials,
  workers,
  worker_instances: workerInstances,
  worktree_leases: worktreeLeases,
} as const;
