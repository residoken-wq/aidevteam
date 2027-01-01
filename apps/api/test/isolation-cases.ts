import {
  API_OPERATIONS,
  type HttpMethod,
  type OpenApiOperationDef,
} from "@aidevteam/contracts";

export type OperationKey = `${HttpMethod} ${string}`;

export function opKey(op: Pick<OpenApiOperationDef, "method" | "path">): OperationKey {
  return `${op.method} ${op.path}`;
}

export interface OrgResources {
  orgId: string;
  orgSlug: string;
  orgName: string;
  projectId: string;
  projectSlug: string;
  projectName: string;
  providerAccountId: string;
  providerAccountSlug: string;
  providerAccountName: string;
  workerId: string;
  workerSlug: string;
  workerName: string;
  agentId: string;
  agentSlug: string;
  agentName: string;
  milestoneId: string;
  milestoneSlug: string;
  milestoneTitle: string;
  epicId: string;
  epicSlug: string;
  epicTitle: string;
  sprintId: string;
  sprintNumber: number;
  sprintName: string;
  taskNumber: number;
  task2Number: number;
  taskTitle: string;
  task2Title: string;
  runId: string;
  repoId: number;
  repoFullName: string;
  prNumber: number;
  prTitle: string;
  reviewId: string;
  escalationId: string;
  manifestId: string;
  manifestDigest: string;
  approvalId: string;
  hotfixIncidentId: string;
  supportProductId: string;
  supportProductSlug: string;
  supportProductName: string;
  supportEnv: "staging";
  supportEnvId: string;
  kbDocId: string;
  kbDocKey: string;
  kbDocTitle: string;
  auditEventId: number;
  adminGithubUserId: number;
  pmGithubUserId: number;
}

export interface ExemptOperation {
  readonly category: "health" | "auth" | "webhook" | "worker_api" | "public_embed" | "platform";
  readonly reason: string;
}

/**
 * Operations intentionally exempt from tenant-resource cross-org checks in API_OPERATIONS.
 * Every exempt operation MUST have a documented category and security rationale.
 */
export const EXEMPT_OPERATIONS: Readonly<Record<string, ExemptOperation>> = {
  "GET /health/live": {
    category: "health",
    reason: "Public liveness probe; returns process status only with zero tenant data.",
  },
  "GET /health/ready": {
    category: "health",
    reason: "Public readiness probe; verifies DB connectivity only with zero tenant data.",
  },
  "GET /auth/github/login": {
    category: "auth",
    reason: "Public OAuth login redirect; no org context.",
  },
  "GET /auth/github/callback": {
    category: "auth",
    reason: "Public OAuth callback; exchanges code and creates session without org params.",
  },
  "GET /auth/me": {
    category: "auth",
    reason: "Returns only the caller's own authenticated session memberships (explicitly asserted separately).",
  },
  "POST /auth/active-org": {
    category: "auth",
    reason: "Switches active org only within the caller's own memberships; cross-org switch is explicitly asserted separately (403).",
  },
  "POST /auth/logout": {
    category: "auth",
    reason: "Revokes only the caller's own session cookie; no org resource.",
  },
  "GET /auth/passkeys": {
    category: "auth",
    reason: "User-scoped passkey list (ADR-015 §2.3); queries only the caller's user_id, never org-scoped.",
  },
  "POST /auth/passkeys/registration/options": {
    category: "auth",
    reason: "User-scoped passkey registration options; bound to caller's user_id and session_id.",
  },
  "POST /auth/passkeys/registration/verify": {
    category: "auth",
    reason: "User-scoped passkey registration verification; bound to caller's user_id and session_id.",
  },
  "DELETE /auth/passkeys/{id}": {
    category: "auth",
    reason: "User-scoped passkey revocation; SQL filters by id AND user_id from session.",
  },
  "POST /auth/step-up/options": {
    category: "auth",
    reason: "User-scoped step-up options; bound to caller's user_id and session_id.",
  },
  "POST /auth/step-up/verify": {
    category: "auth",
    reason: "User-scoped step-up verification; writes step_up_at only to caller's active session_id.",
  },
  "POST /worker-api/v1/instances": {
    category: "worker_api",
    reason:
      "Remote runner Worker API (D6-4a): no user session; authenticated by a bearer token whose SHA-256 is in WORKER_API_TOKEN_SHA256, and every run operation checks lease_owner + claim_token. Disabled (404) unless WORKER_API_ENABLED.",
  },
  "POST /worker-api/v1/instances/{instanceId}/heartbeat": {
    category: "worker_api",
    reason:
      "Remote runner Worker API (D6-4a): no user session; authenticated by a bearer token whose SHA-256 is in WORKER_API_TOKEN_SHA256, and every run operation checks lease_owner + claim_token. Disabled (404) unless WORKER_API_ENABLED.",
  },
  "POST /worker-api/v1/instances/{instanceId}/stop": {
    category: "worker_api",
    reason:
      "Remote runner Worker API (D6-4a): no user session; authenticated by a bearer token whose SHA-256 is in WORKER_API_TOKEN_SHA256, and every run operation checks lease_owner + claim_token. Disabled (404) unless WORKER_API_ENABLED.",
  },
  "POST /worker-api/v1/instances/{instanceId}/claim": {
    category: "worker_api",
    reason:
      "Remote runner Worker API (D6-4a): no user session; authenticated by a bearer token whose SHA-256 is in WORKER_API_TOKEN_SHA256, and every run operation checks lease_owner + claim_token. Disabled (404) unless WORKER_API_ENABLED.",
  },
  "POST /worker-api/v1/runs/{runId}/complete": {
    category: "worker_api",
    reason:
      "Remote runner Worker API (D6-4a): no user session; authenticated by a bearer token whose SHA-256 is in WORKER_API_TOKEN_SHA256, and every run operation checks lease_owner + claim_token. Disabled (404) unless WORKER_API_ENABLED.",
  },
  "POST /worker-api/v1/runs/{runId}/repo-token": {
    category: "worker_api",
    reason:
      "Remote runner Worker API (D6-4b): bearer worker token plus lease_owner + claim_token of a RUNNING run; org and repo come from the run, never from the request. Disabled (404) unless WORKER_API_CODING_ENABLED.",
  },
  "POST /worker-api/v1/runs/{runId}/propose-patch": {
    category: "worker_api",
    reason:
      "Remote runner Worker API (D6-4b): bearer worker token plus lease_owner + claim_token of a RUNNING run; org and repo come from the run, never from the request. Disabled (404) unless WORKER_API_CODING_ENABLED.",
  },
  "POST /worker-api/v1/runs/{runId}/pull-request": {
    category: "worker_api",
    reason:
      "Remote runner Worker API (D6-4b): bearer worker token plus lease_owner + claim_token of a RUNNING run; org and repo come from the run, never from the request. Disabled (404) unless WORKER_API_CODING_ENABLED.",
  },
  "POST /worker-api/v1/runs/{runId}/tool-approvals": {
    category: "worker_api",
    reason:
      "SDK-2a Worker API: bearer worker token (org from the credential), instance of the same org, lease_owner + claim_token of a RUNNING sdk_agent run; cross-org run or instance → 404 + worker_api.cross_org_denied (run-agent.test.ts). Disabled (404) unless SDK_AGENT_ENABLED.",
  },
  "GET /worker-api/v1/runs/{runId}/tool-approvals/{approvalId}": {
    category: "worker_api",
    reason:
      "SDK-2a Worker API long-poll: same checks as the create route (instance id and claim token in headers); the approval is read with run_id + org_id. Disabled (404) unless SDK_AGENT_ENABLED.",
  },
  "POST /worker-api/v1/runs/{runId}/events": {
    category: "worker_api",
    reason:
      "SDK-2a Worker API: same checks as the tool-approval route; rows are written with the run's org. Disabled (404) for sdk_agent runs unless SDK_AGENT_ENABLED; a remote_coding run accepts milestone codes only (RUN-PROGRESS-1, run-agent.test.ts).",
  },
  "POST /webhooks/github": {
    category: "webhook",
    reason: "Public GitHub App webhook authenticated via HMAC signature; no user session or org path param.",
  },
  "GET /support/embed/frame-policy": {
    category: "public_embed",
    reason: "Public widget CSP lookup scoped by publishable_key_id; no user session.",
  },
  "POST /support/embed/handshake": {
    category: "public_embed",
    reason: "Public widget handshake scoped by publishable_key_id + HMAC secret; no user session.",
  },
  "POST /support/embed/messages": {
    category: "public_embed",
    reason: "Public widget message post authenticated by short-lived conversation bearer token.",
  },
  "GET /support/embed/messages": {
    category: "public_embed",
    reason: "Public widget message list authenticated by short-lived conversation bearer token.",
  },
  "POST /support/embed/tickets": {
    category: "public_embed",
    reason: "Public widget ticket intake authenticated by short-lived conversation bearer token; scoped to the token's product (P8-04A).",
  },
  "GET /support/embed/tickets": {
    category: "public_embed",
    reason: "Public widget ticket list authenticated by conversation bearer token; filtered by tenant_hash + end_user_ref (P8-04A).",
  },
  "GET /platform/orgs": {
    category: "platform",
    reason: "Platform-admin-only org registry; org_admin gets 403 (explicitly asserted separately).",
  },
  "GET /platform/orgs/{slug}": {
    category: "platform",
    reason: "Platform-admin-only org detail; org_admin gets 403 (explicitly asserted separately).",
  },
  "POST /platform/orgs": {
    category: "platform",
    reason: "Platform-admin-only org creation; org_admin gets 403.",
  },
  "PATCH /platform/orgs/{slug}": {
    category: "platform",
    reason: "Platform-admin-only org update; org_admin gets 403.",
  },
  "POST /platform/orgs/{slug}/archive": {
    category: "platform",
    reason: "Platform-admin-only org archive; org_admin gets 403.",
  },
  "POST /platform/orgs/{slug}/restore": {
    category: "platform",
    reason: "Platform-admin-only org restore; org_admin gets 403.",
  },
  "PUT /platform/orgs/{orgSlug}/provider-accounts/{id}/secret": {
    category: "platform",
    reason: "Platform-admin-only provider secret write (SEC-3); org_admin gets 403.",
  },
  "DELETE /platform/orgs/{orgSlug}/provider-accounts/{id}/secret": {
    category: "platform",
    reason: "Platform-admin-only provider secret delete (SEC-3); org_admin gets 403.",
  },
};

export interface CrossOrgDirectCase {
  readonly mode: "direct_param";
  readonly expectedStatus: 404 | 403;
  readonly resolvePath: (b: OrgResources) => string;
  readonly query?: (b: OrgResources) => Record<string, string>;
  readonly body?: (b: OrgResources) => Record<string, unknown>;
}

export interface CrossOrgListCase {
  readonly mode: "list_no_leak";
  readonly expectedStatus: 200;
  readonly path: string;
  readonly query?: (b: OrgResources) => Record<string, string>;
  readonly acceptCsv?: boolean;
}

export interface CrossOrgSessionWriteCase {
  readonly mode: "session_write";
  readonly path: string;
  readonly expectedStatuses: readonly number[];
  readonly body: (b: OrgResources) => Record<string, unknown>;
}

export type CrossOrgCase =
  | CrossOrgDirectCase
  | CrossOrgListCase
  | CrossOrgSessionWriteCase;

const currentHcmMonth = (): string => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === "year")?.value ?? "2026";
  const m = parts.find((p) => p.type === "month")?.value ?? "12";
  return `${y}-${m}`;
};

const monthBoundsIso = (): { from: string; to: string } => {
  const now = new Date();
  const from = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const to = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
  return { from, to };
};

/**
 * Exhaustive cross-org isolation test cases for every non-exempt operation in API_OPERATIONS.
 * Every parameterized route uses real Org B identifiers and valid payloads so validation passes
 * and the database/scope isolation layer is exercised end-to-end.
 */
export const CROSS_ORG_CASES: Readonly<Record<string, CrossOrgCase>> = {
  // Org & Members
  "GET /org": {
    mode: "list_no_leak",
    expectedStatus: 200,
    path: "/org",
  },
  "GET /org/members": {
    mode: "list_no_leak",
    expectedStatus: 200,
    path: "/org/members",
  },
  "POST /org/members/roles": {
    mode: "session_write",
    path: "/org/members/roles",
    expectedStatuses: [200],
    // Grants a role to an allowlisted neutral user in Org A only; never touches Org B.
    body: () => ({ githubUserId: 900000008, role: "project_member" }),
  },
  "DELETE /org/members/roles": {
    mode: "session_write",
    path: "/org/members/roles",
    expectedStatuses: [200],
    // Revoking Org B admin's role while in Org A session only affects Org A (no-op) and never touches Org B.
    body: (b) => ({ githubUserId: b.adminGithubUserId, role: "org_admin" }),
  },

  // Audit
  "GET /audit/events": {
    mode: "list_no_leak",
    expectedStatus: 200,
    path: "/audit/events",
    query: () => ({ limit: "100" }),
  },
  "GET /audit/events/{id}": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/audit/events/${b.auditEventId}`,
  },
  "GET /audit/search": {
    mode: "list_no_leak",
    expectedStatus: 200,
    path: "/audit/search",
    query: (b) => ({ actor: String(b.adminGithubUserId), limit: "100" }),
  },

  // Stats & Projects
  "GET /stats/projects": {
    mode: "list_no_leak",
    expectedStatus: 200,
    path: "/stats/projects",
    query: () => ({ includeArchived: "true" }),
  },
  "GET /projects": {
    mode: "list_no_leak",
    expectedStatus: 200,
    path: "/projects",
    query: () => ({ archived: "true", limit: "100" }),
  },
  "GET /projects/{slug}": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}`,
  },
  "POST /projects": {
    mode: "session_write",
    path: "/projects",
    expectedStatuses: [201],
    body: () => ({ slug: "proj-a-iso-session-create", name: "Session Create Test" }),
  },
  "PATCH /projects/{slug}": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}`,
    body: () => ({ name: "Cross Org Tamper" }),
  },
  "POST /projects/{slug}/archive": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/archive`,
  },
  "GET /projects/{slug}/members": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/members`,
  },
  "POST /projects/{slug}/members": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/members`,
    body: (b) => ({ githubUserId: b.pmGithubUserId, access: "write" }),
  },
  "DELETE /projects/{slug}/members": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/members`,
    body: (b) => ({ githubUserId: b.pmGithubUserId }),
  },
  "GET /projects/{slug}/github": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/github`,
    query: () => ({ state: "all" }),
  },
  "GET /projects/{slug}/github/status": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/github/status`,
  },
  "GET /projects/{slug}/github/linkable-repos": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/github/linkable-repos`,
  },
  "POST /projects/{slug}/github/linkable-repos/sync": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/github/linkable-repos/sync`,
    body: () => ({}),
  },
  "POST /projects/{slug}/github/repos": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/github/repos`,
    body: (b) => ({ fullName: b.repoFullName }),
  },
  "DELETE /projects/{slug}/github/repos/{owner}/{name}": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/github/repos/${b.repoFullName}`,
  },

  // Planning: Epics, Milestones, Sprints
  "GET /projects/{slug}/epics": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/epics`,
  },
  "POST /projects/{slug}/epics": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/epics`,
    body: () => ({ slug: "tamper-epic", title: "Tamper Epic" }),
  },
  "GET /projects/{slug}/epics/{epicSlug}": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/epics/${b.epicSlug}`,
  },
  "PATCH /projects/{slug}/epics/{epicSlug}": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/epics/${b.epicSlug}`,
    body: () => ({ title: "Tamper Epic" }),
  },
  "POST /projects/{slug}/epics/{epicSlug}/archive": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/epics/${b.epicSlug}/archive`,
  },
  "GET /projects/{slug}/milestones": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/milestones`,
  },
  "POST /projects/{slug}/milestones": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/milestones`,
    body: () => ({ slug: "tamper-ms", title: "Tamper Milestone" }),
  },
  "GET /projects/{slug}/milestones/{milestoneSlug}": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/milestones/${b.milestoneSlug}`,
  },
  "PATCH /projects/{slug}/milestones/{milestoneSlug}": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/milestones/${b.milestoneSlug}`,
    body: () => ({ title: "Tamper Milestone" }),
  },
  "POST /projects/{slug}/milestones/{milestoneSlug}/archive": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/milestones/${b.milestoneSlug}/archive`,
  },
  "GET /projects/{slug}/sprints": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/sprints`,
  },
  "POST /projects/{slug}/sprints": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/sprints`,
    body: () => ({ name: "Tamper Sprint", startDate: "2026-12-01", endDate: "2026-12-14" }),
  },
  "GET /projects/{slug}/sprints/{number}": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/sprints/${b.sprintNumber}`,
  },
  "PATCH /projects/{slug}/sprints/{number}": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/sprints/${b.sprintNumber}`,
    body: () => ({ name: "Tamper Sprint" }),
  },
  "POST /projects/{slug}/sprints/{number}/transitions": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/sprints/${b.sprintNumber}/transitions`,
    body: () => ({ to: "ACTIVE" }),
  },

  // Docs Drafts (P9-01B)
  "POST /projects/{slug}/docs-drafts": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/docs-drafts`,
    body: () => ({ releaseVersion: "1.0.0", targetSha: "a".repeat(40) }),
  },
  "GET /projects/{slug}/docs-drafts": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/docs-drafts`,
  },
  "GET /projects/{slug}/docs-drafts/{id}": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) =>
      `/projects/${b.projectSlug}/docs-drafts/00000000-0000-4000-8000-000000000001`,
  },
  "POST /projects/{slug}/docs-drafts/{id}/review": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) =>
      `/projects/${b.projectSlug}/docs-drafts/00000000-0000-4000-8000-000000000001/review`,
    body: () => ({ contentDigest: `sha256:${"a".repeat(64)}` }),
  },
  "POST /projects/{slug}/docs-drafts/{id}/publish": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) =>
      `/projects/${b.projectSlug}/docs-drafts/00000000-0000-4000-8000-000000000001/publish`,
  },

  // Provider Accounts
  "GET /provider-accounts": {
    mode: "list_no_leak",
    expectedStatus: 200,
    path: "/provider-accounts",
    query: () => ({ archived: "true", limit: "100" }),
  },
  "GET /provider-accounts/{slug}": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/provider-accounts/${b.providerAccountSlug}`,
  },
  "POST /provider-accounts": {
    mode: "session_write",
    path: "/provider-accounts",
    expectedStatuses: [201],
    body: () => ({
      slug: "pa-a-iso-session-create",
      name: "PA Session Create",
      provider: "anthropic",
    }),
  },
  "PATCH /provider-accounts/{slug}": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/provider-accounts/${b.providerAccountSlug}`,
    body: () => ({ name: "Cross Org Tamper" }),
  },
  "POST /provider-accounts/{slug}/archive": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/provider-accounts/${b.providerAccountSlug}/archive`,
  },
  "POST /provider-accounts/{slug}/license": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/provider-accounts/${b.providerAccountSlug}/license`,
    body: () => ({ licenseStatus: "prohibited" }),
  },
  "PUT /provider-accounts/{id}/secret": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/provider-accounts/${b.providerAccountId}/secret`,
    body: () => ({ apiKey: ["sk", "ant", "iso", "test", "0123456789abcdef"].join("-") }),
  },
  "DELETE /provider-accounts/{id}/secret": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/provider-accounts/${b.providerAccountId}/secret`,
  },
  "PUT /provider-accounts/{id}/usage-mode": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/provider-accounts/${b.providerAccountId}/usage-mode`,
    body: () => ({ usageMode: "assisted" }),
  },

  // Workers
  "GET /workers": {
    mode: "list_no_leak",
    expectedStatus: 200,
    path: "/workers",
    query: () => ({ archived: "true", limit: "100" }),
  },
  "GET /workers/{slug}": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/workers/${b.workerSlug}`,
  },
  "POST /workers": {
    mode: "session_write",
    path: "/workers",
    // Referencing Org B's projectSlug from Org A session must fail with 404/422 (cannot bind worker to Org B project).
    expectedStatuses: [404, 422],
    body: (b) => ({
      slug: "worker-a-cross-proj-attempt",
      name: "Cross Proj Worker",
      type: "mock",
      workspacePath: "/srv/workspaces/cross-proj-attempt",
      projectSlug: b.projectSlug,
    }),
  },
  "PATCH /workers/{slug}": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/workers/${b.workerSlug}`,
    body: () => ({ name: "Cross Org Tamper" }),
  },
  "POST /workers/{slug}/archive": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/workers/${b.workerSlug}/archive`,
  },

  // Agents & Agent Monitor
  // AGT-1: instance-wide model allowlist (config only, no org rows); must not leak org B data.
  "GET /agent-models": {
    mode: "list_no_leak",
    expectedStatus: 200,
    path: "/agent-models",
  },
  "GET /agents/monitor": {
    mode: "list_no_leak",
    expectedStatus: 200,
    path: "/agents/monitor",
  },
  "GET /agents": {
    mode: "list_no_leak",
    expectedStatus: 200,
    path: "/agents",
    query: () => ({ archived: "true", limit: "100" }),
  },
  "GET /agents/{slug}": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/agents/${b.agentSlug}`,
  },
  "GET /agents/{id}/versions": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/agents/${b.agentId}/versions`,
  },
  "POST /agents": {
    mode: "session_write",
    path: "/agents",
    // Referencing Org B's providerAccountSlug from Org A session must fail with 404/422.
    expectedStatuses: [404, 422],
    body: (b) => ({
      slug: "agent-a-cross-pa-attempt",
      name: "Cross PA Agent",
      providerAccountSlug: b.providerAccountSlug,
    }),
  },
  "PATCH /agents/{slug}": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/agents/${b.agentSlug}`,
    body: () => ({ name: "Cross Org Tamper" }),
  },
  "POST /agents/{slug}/archive": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/agents/${b.agentSlug}/archive`,
  },

  // Tasks, Search, Dependencies, Contracts, Activity, PRs, Reviews
  "GET /tasks/search": {
    mode: "list_no_leak",
    expectedStatus: 200,
    path: "/tasks/search",
    query: (b) => ({ project: b.projectSlug, includeArchived: "true", limit: "100" }),
  },
  "GET /projects/{projectSlug}/tasks": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/tasks`,
  },
  "GET /projects/{projectSlug}/tasks/{number}": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/tasks/${b.taskNumber}`,
  },
  "POST /projects/{projectSlug}/tasks": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/tasks`,
    body: () => ({ title: "Cross Org Task Tamper" }),
  },
  "PATCH /projects/{projectSlug}/tasks/{number}": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/tasks/${b.taskNumber}`,
    body: () => ({ title: "Cross Org Task Tamper" }),
  },
  "POST /projects/{projectSlug}/tasks/{number}/transitions": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/tasks/${b.taskNumber}/transitions`,
    body: () => ({ expectedFrom: "BACKLOG", to: "TODO" }),
  },
  "GET /projects/{projectSlug}/task-dependencies": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/task-dependencies`,
  },
  "GET /projects/{projectSlug}/contracts": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/contracts`,
  },
  "GET /projects/{projectSlug}/tasks/{number}/dependencies": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/tasks/${b.taskNumber}/dependencies`,
  },
  "GET /projects/{projectSlug}/tasks/{number}/pull-requests": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/tasks/${b.taskNumber}/pull-requests`,
  },
  "POST /projects/{projectSlug}/tasks/{number}/dependencies": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/tasks/${b.task2Number}/dependencies`,
    body: (b) => ({ dependsOn: b.taskNumber }),
  },
  "DELETE /projects/{projectSlug}/tasks/{number}/dependencies": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/tasks/${b.task2Number}/dependencies`,
    body: (b) => ({ dependsOn: b.taskNumber }),
  },
  "GET /projects/{projectSlug}/tasks/{number}/contract": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/tasks/${b.taskNumber}/contract`,
  },
  "PUT /projects/{projectSlug}/tasks/{number}/contract": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/tasks/${b.taskNumber}/contract`,
    body: () => ({
      version: 1,
      objective: "Cross org tamper contract",
      acceptanceCriteria: [{ id: "AC-1", text: "Tamper" }],
      allowedPaths: ["apps/api/**"],
      forbiddenPaths: [],
      testCommands: [["pnpm", "test"]],
      outOfScope: [],
    }),
  },
  "GET /projects/{projectSlug}/tasks/{number}/contract/prompt": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/tasks/${b.taskNumber}/contract/prompt`,
  },
  "POST /projects/{projectSlug}/tasks/{number}/contract/approve": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/tasks/${b.taskNumber}/contract/approve`,
  },
  "DELETE /projects/{projectSlug}/tasks/{number}/contract/approve": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/tasks/${b.taskNumber}/contract/approve`,
  },
  "POST /projects/{projectSlug}/tasks/{number}/github-issue": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/tasks/${b.taskNumber}/github-issue`,
    body: (b) => ({ repoId: b.repoId }),
  },
  "GET /projects/{projectSlug}/tasks/{number}/activity": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/tasks/${b.taskNumber}/activity`,
  },
  "POST /projects/{projectSlug}/tasks/{number}/comments": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/tasks/${b.taskNumber}/comments`,
    body: () => ({ body: "Cross org comment tamper" }),
  },
  "GET /projects/{projectSlug}/tasks/{number}/reviews": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/tasks/${b.taskNumber}/reviews`,
  },
  "POST /projects/{projectSlug}/tasks/{number}/pull-requests/{repoId}/{prNumber}/reviews": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) =>
      `/projects/${b.projectSlug}/tasks/${b.taskNumber}/pull-requests/${b.repoId}/${b.prNumber}/reviews`,
  },
  "POST /projects/{projectSlug}/tasks/{number}/reviews/{reviewId}/publish": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) =>
      `/projects/${b.projectSlug}/tasks/${b.taskNumber}/reviews/${b.reviewId}/publish`,
  },
  "POST /projects/{projectSlug}/tasks/{number}/reviews/{reviewId}/fix": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) =>
      `/projects/${b.projectSlug}/tasks/${b.taskNumber}/reviews/${b.reviewId}/fix`,
    body: (b) => ({ workerSlug: b.workerSlug }),
  },

  // Runs
  "GET /runs": {
    mode: "list_no_leak",
    expectedStatus: 200,
    path: "/runs",
    query: (b) => ({ project: b.projectSlug, limit: "100" }),
  },
  "POST /projects/{projectSlug}/tasks/{number}/dispatch": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/tasks/${b.taskNumber}/dispatch`,
    body: (b) => ({ workerSlug: b.workerSlug }),
  },
  "POST /projects/{projectSlug}/tasks/{number}/assisted-runs": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/tasks/${b.taskNumber}/assisted-runs`,
    body: () => ({ tool: "claude_code" }),
  },
  "GET /projects/{projectSlug}/tasks/{number}/runs": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/tasks/${b.taskNumber}/runs`,
  },
  "GET /runs/{id}": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/runs/${b.runId}`,
  },
  "GET /runs/{id}/assisted-brief": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/runs/${b.runId}/assisted-brief`,
  },
  "POST /runs/{id}/assisted-pr": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/runs/${b.runId}/assisted-pr`,
    body: (b) => ({ prUrl: `https://github.com/${b.repoFullName}/pull/1` }),
  },
  "GET /runs/{id}/patch-proposals": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/runs/${b.runId}/patch-proposals`,
  },
  "POST /runs/{id}/cancel": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/runs/${b.runId}/cancel`,
  },
  "GET /runs/{id}/tool-approvals": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/runs/${b.runId}/tool-approvals`,
  },
  "POST /runs/{id}/tool-approvals/{approvalId}/decision": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/runs/${b.runId}/tool-approvals/00000000-0000-4000-8000-000000000000/decision`,
    body: () => ({ decision: "deny" }),
  },
  "GET /tool-approvals": {
    mode: "list_no_leak",
    expectedStatus: 200,
    path: "/tool-approvals",
  },
  "GET /runs/{id}/events": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/runs/${b.runId}/events`,
  },
  "GET /runs/{id}/events/stream": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/runs/${b.runId}/events/stream`,
  },

  // Dashboard, Portfolio, Run Metrics, Usage Analytics, Approvals, Calendar, Owner Inbox
  "GET /dashboard": {
    mode: "list_no_leak",
    expectedStatus: 200,
    path: "/dashboard",
  },
  "GET /portfolio": {
    mode: "list_no_leak",
    expectedStatus: 200,
    path: "/portfolio",
    query: () => ({ window: "7d" }),
  },
  "GET /metrics/runs": {
    mode: "list_no_leak",
    expectedStatus: 200,
    path: "/metrics/runs",
    query: () => ({ window: "7d" }),
  },
  "GET /usage": {
    mode: "list_no_leak",
    expectedStatus: 200,
    path: "/usage",
    query: () => ({ month: currentHcmMonth() }),
  },
  "GET /budgets": {
    mode: "list_no_leak",
    expectedStatus: 200,
    path: "/budgets",
  },
  "GET /approvals": {
    mode: "list_no_leak",
    expectedStatus: 200,
    path: "/approvals",
    query: () => ({ limit: "100" }),
  },
  "GET /approvals/pending-releases": {
    mode: "list_no_leak",
    expectedStatus: 200,
    path: "/approvals/pending-releases",
  },
  "GET /approvals/queues": {
    mode: "list_no_leak",
    expectedStatus: 200,
    path: "/approvals/queues",
  },
  "GET /approvals/{id}": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/approvals/${b.approvalId}`,
  },
  "GET /approvals/receipts/export": {
    mode: "list_no_leak",
    expectedStatus: 200,
    path: "/approvals/receipts/export",
    query: () => {
      const { from, to } = monthBoundsIso();
      return { format: "json", from, to };
    },
  },
  "GET /releases/calendar": {
    mode: "list_no_leak",
    expectedStatus: 200,
    path: "/releases/calendar",
    query: () => ({ month: currentHcmMonth() }),
  },
  "GET /owner-inbox": {
    mode: "list_no_leak",
    expectedStatus: 200,
    path: "/owner-inbox",
  },

  // Support Products & Support KB
  "GET /support/products": {
    mode: "list_no_leak",
    expectedStatus: 200,
    path: "/support/products",
    query: () => ({ include_archived: "true", limit: "100" }),
  },
  "GET /projects/{slug}/support-product": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/support-product`,
  },
  "POST /projects/{slug}/support-product": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/support-product`,
    body: () => ({ product_slug: "tamper-prod", display_name: "Tamper Product" }),
  },
  "PATCH /projects/{slug}/support-product": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/support-product`,
    body: () => ({ display_name: "Tamper Product" }),
  },
  "DELETE /projects/{slug}/support-product": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/support-product`,
  },
  "GET /projects/{slug}/support-product/environments": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/support-product/environments`,
  },
  "GET /projects/{slug}/support-product/environments/{env}": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/support-product/environments/${b.supportEnv}`,
  },
  "POST /projects/{slug}/support-product/environments": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/support-product/environments`,
    body: () => ({
      environment: "production",
      allowed_origins: ["https://tamper.example.com"],
      identity_verification_secret_ref: "env:AIDEV_SECRET_SUPPORT_TAMPER_ENV",
    }),
  },
  "PATCH /projects/{slug}/support-product/environments/{env}": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/support-product/environments/${b.supportEnv}`,
    body: () => ({ allowed_origins: ["https://tamper.example.com"] }),
  },
  "DELETE /projects/{slug}/support-product/environments/{env}": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/projects/${b.projectSlug}/support-product/environments/${b.supportEnv}`,
  },
  "GET /projects/{slug}/support-product/environments/{env}/releases": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) =>
      `/projects/${b.projectSlug}/support-product/environments/${b.supportEnv}/releases`,
  },
  "POST /projects/{slug}/support-product/environments/{env}/releases": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) =>
      `/projects/${b.projectSlug}/support-product/environments/${b.supportEnv}/releases`,
    body: () => ({
      release_version: "9.9.9",
      target_sha: "a".repeat(40),
      deployed_at: "2026-12-07T09:00:00Z",
    }),
  },
  "GET /support/products/{id}/kb/documents": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/support/products/${b.supportProductId}/kb/documents`,
  },
  "POST /support/products/{id}/kb/documents": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/support/products/${b.supportProductId}/kb/documents`,
    body: () => ({
      doc_key: "tamper-kb-doc",
      title: "Tamper KB",
      body_markdown: "Tamper content.",
    }),
  },
  "POST /support/products/{id}/kb/documents/{docId}/approve": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) =>
      `/support/products/${b.supportProductId}/kb/documents/${b.kbDocId}/approve`,
  },
  "POST /support/products/{id}/kb/documents/{docId}/archive": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) =>
      `/support/products/${b.supportProductId}/kb/documents/${b.kbDocId}/archive`,
  },
  "GET /support/products/{id}/kb/search": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/support/products/${b.supportProductId}/kb/search`,
    query: () => ({ q: "secret" }),
  },
  "POST /support/products/{id}/kb/proposals": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/support/products/${b.supportProductId}/kb/proposals`,
    body: () => ({
      ticket_id: "00000000-0000-4000-8000-000000000001",
      document_id: "00000000-0000-4000-8000-000000000002",
      kind: "missing_step",
    }),
  },
  "GET /support/products/{id}/kb/proposals": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/support/products/${b.supportProductId}/kb/proposals`,
  },
  "GET /support/products/{id}/kb/proposals/{proposalId}": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) =>
      `/support/products/${b.supportProductId}/kb/proposals/00000000-0000-4000-8000-000000000003`,
  },
  "POST /support/products/{id}/kb/proposals/{proposalId}/approve": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) =>
      `/support/products/${b.supportProductId}/kb/proposals/00000000-0000-4000-8000-000000000003/approve`,
  },
  "POST /support/products/{id}/kb/proposals/{proposalId}/reject": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) =>
      `/support/products/${b.supportProductId}/kb/proposals/00000000-0000-4000-8000-000000000003/reject`,
  },
  "GET /support/products/{id}/tickets": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) => `/support/products/${b.supportProductId}/tickets`,
  },
  "GET /support/products/{id}/tickets/{ticketId}": {
    mode: "direct_param",
    expectedStatus: 404,
    // Org B product id is real; the ticket id is a fixed UUID because the widget gateway (ticket intake) is disabled in testConfig().
    resolvePath: (b) => `/support/products/${b.supportProductId}/tickets/00000000-0000-4000-8000-000000000001`,
  },
  "GET /support/products/{id}/tickets/{ticketId}/suggestions": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) =>
      `/support/products/${b.supportProductId}/tickets/00000000-0000-4000-8000-000000000001/suggestions`,
  },
  "GET /support/products/{id}/tickets/{ticketId}/status-feedback": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) =>
      `/support/products/${b.supportProductId}/tickets/00000000-0000-4000-8000-000000000001/status-feedback`,
  },
  "POST /support/products/{id}/tickets/{ticketId}/status-feedback/publish": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) =>
      `/support/products/${b.supportProductId}/tickets/00000000-0000-4000-8000-000000000001/status-feedback/publish`,
    body: () => ({
      locale: "vi",
      messageKind: "acknowledged",
      expectedDraftSha256: "0".repeat(64),
    }),
  },
  "POST /support/products/{id}/tickets/{ticketId}/task": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) =>
      `/support/products/${b.supportProductId}/tickets/00000000-0000-4000-8000-000000000001/task`,
    body: () => ({
      confirm: true,
      title: "Cross-org probe task",
      body: "Cross-org isolation regression test payload.",
    }),
  },
  "POST /support/products/{id}/tickets/{ticketId}/severity": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) =>
      `/support/products/${b.supportProductId}/tickets/00000000-0000-4000-8000-000000000001/severity`,
    body: () => ({
      severity: "SEV3",
      reason: "Cross-org isolation regression probe.",
    }),
  },
  "POST /support/products/{id}/tickets/{ticketId}/answer-suggestion": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) =>
      `/support/products/${b.supportProductId}/tickets/00000000-0000-4000-8000-000000000001/answer-suggestion`,
    body: () => ({
      query: "Cross-org isolation regression probe.",
      locale: "vi",
    }),
  },
  "POST /support/products/{id}/tickets/{ticketId}/status": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) =>
      `/support/products/${b.supportProductId}/tickets/00000000-0000-4000-8000-000000000001/status`,
    body: () => ({
      from: "open",
      to: "triaged",
      reason: "Cross-org isolation regression probe.",
    }),
  },
  "PUT /support/products/{id}/tickets/{ticketId}/duplicate-of": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) =>
      `/support/products/${b.supportProductId}/tickets/00000000-0000-4000-8000-000000000001/duplicate-of`,
    body: () => ({
      duplicateOfTicketId: "00000000-0000-4000-8000-000000000002",
    }),
  },
  "DELETE /support/products/{id}/tickets/{ticketId}/duplicate-of": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) =>
      `/support/products/${b.supportProductId}/tickets/00000000-0000-4000-8000-000000000001/duplicate-of`,
  },
  "POST /support/products/{id}/tickets/{ticketId}/hotfix": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) =>
      `/support/products/${b.supportProductId}/tickets/00000000-0000-4000-8000-000000000001/hotfix`,
    body: (b) => ({
      incident_id: b.hotfixIncidentId,
    }),
  },
  "DELETE /support/products/{id}/tickets/{ticketId}/hotfix": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) =>
      `/support/products/${b.supportProductId}/tickets/00000000-0000-4000-8000-000000000001/hotfix`,
  },
  "GET /support/products/{id}/tickets/{ticketId}/fix-verification": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) =>
      `/support/products/${b.supportProductId}/tickets/00000000-0000-4000-8000-000000000001/fix-verification`,
  },
  "POST /support/products/{id}/tickets/{ticketId}/fix-verification": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) =>
      `/support/products/${b.supportProductId}/tickets/00000000-0000-4000-8000-000000000001/fix-verification`,
    body: () => ({
      outcome: "not_fixed",
      reason: "Cross-org isolation regression probe.",
    }),
  },
  "GET /support/products/{id}/environments/{envId}/connectors/sentry": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) =>
      `/support/products/${b.supportProductId}/environments/${b.supportEnvId}/connectors/sentry`,
  },
  "PUT /support/products/{id}/environments/{envId}/connectors/sentry": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) =>
      `/support/products/${b.supportProductId}/environments/${b.supportEnvId}/connectors/sentry`,
    body: () => ({
      enabled: false,
      api_base_url: "https://sentry.io",
      provider_org_slug: "tamper-org",
      provider_project_ref: "12345",
      read_token_secret_ref: "env:AIDEV_SECRET_SUPPORT_TAMPER_SENTRY",
    }),
  },
  "GET /support/products/{id}/tickets/{ticketId}/evidence-links": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) =>
      `/support/products/${b.supportProductId}/tickets/00000000-0000-4000-8000-000000000001/evidence-links`,
  },
  "POST /support/products/{id}/tickets/{ticketId}/evidence-links": {
    mode: "direct_param",
    expectedStatus: 404,
    resolvePath: (b) =>
      `/support/products/${b.supportProductId}/tickets/00000000-0000-4000-8000-000000000001/evidence-links`,
    body: () => ({ provider: "sentry" }),
  },
};

export interface ProjectScopedCase {
  readonly expectedStatus: 404 | 403;
  readonly reason: string;
  readonly resolvePath: (unassigned: OrgResources) => string;
  readonly query?: (unassigned: OrgResources) => Record<string, string>;
  readonly body?: (unassigned: OrgResources) => Record<string, unknown>;
}

/**
 * Every project-scoped parameterized operation in API_OPERATIONS, tested with pm_a
 * (project_member in Org A, assigned ONLY to proj-a-assigned, NOT assigned to proj-a-unassigned).
 */
export const PROJECT_SCOPED_CASES: Readonly<Record<string, ProjectScopedCase>> = {
  "GET /projects/{slug}": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for unassigned project",
    resolvePath: (x) => `/projects/${x.projectSlug}`,
  },
  "PATCH /projects/{slug}": {
    expectedStatus: 403,
    reason: "project_member lacks project:write at RBAC guard",
    resolvePath: (x) => `/projects/${x.projectSlug}`,
    body: () => ({ name: "PM Tamper" }),
  },
  "POST /projects/{slug}/archive": {
    expectedStatus: 403,
    reason: "project_member lacks project:write at RBAC guard",
    resolvePath: (x) => `/projects/${x.projectSlug}/archive`,
  },
  "GET /projects/{slug}/members": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for unassigned project",
    resolvePath: (x) => `/projects/${x.projectSlug}/members`,
  },
  "POST /projects/{slug}/members": {
    expectedStatus: 403,
    reason: "project_member lacks project:assign at RBAC guard",
    resolvePath: (x) => `/projects/${x.projectSlug}/members`,
    body: (x) => ({ githubUserId: x.pmGithubUserId, access: "write" }),
  },
  "DELETE /projects/{slug}/members": {
    expectedStatus: 403,
    reason: "project_member lacks project:assign at RBAC guard",
    resolvePath: (x) => `/projects/${x.projectSlug}/members`,
    body: (x) => ({ githubUserId: x.pmGithubUserId }),
  },
  "GET /projects/{slug}/github": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for unassigned project",
    resolvePath: (x) => `/projects/${x.projectSlug}/github`,
  },
  "GET /projects/{slug}/github/status": {
    expectedStatus: 403,
    reason: "project_member lacks project:repo_link at RBAC guard",
    resolvePath: (x) => `/projects/${x.projectSlug}/github/status`,
  },
  "GET /projects/{slug}/github/linkable-repos": {
    expectedStatus: 403,
    reason: "project_member lacks project:repo_link at RBAC guard",
    resolvePath: (x) => `/projects/${x.projectSlug}/github/linkable-repos`,
  },
  "POST /projects/{slug}/github/linkable-repos/sync": {
    expectedStatus: 403,
    reason: "project_member lacks project:repo_link at RBAC guard",
    resolvePath: (x) => `/projects/${x.projectSlug}/github/linkable-repos/sync`,
    body: () => ({}),
  },
  "POST /projects/{slug}/github/repos": {
    expectedStatus: 403,
    reason: "project_member lacks project:repo_link at RBAC guard",
    resolvePath: (x) => `/projects/${x.projectSlug}/github/repos`,
    body: (x) => ({ fullName: x.repoFullName }),
  },
  "DELETE /projects/{slug}/github/repos/{owner}/{name}": {
    expectedStatus: 403,
    reason: "project_member lacks project:repo_link at RBAC guard",
    resolvePath: (x) => `/projects/${x.projectSlug}/github/repos/${x.repoFullName}`,
  },
  "GET /projects/{slug}/epics": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for unassigned project",
    resolvePath: (x) => `/projects/${x.projectSlug}/epics`,
  },
  "POST /projects/{slug}/epics": {
    expectedStatus: 403,
    reason: "project_member lacks project:write at RBAC guard",
    resolvePath: (x) => `/projects/${x.projectSlug}/epics`,
    body: () => ({ slug: "pm-tamper-epic", title: "PM Tamper" }),
  },
  "GET /projects/{slug}/epics/{epicSlug}": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for unassigned project",
    resolvePath: (x) => `/projects/${x.projectSlug}/epics/${x.epicSlug}`,
  },
  "PATCH /projects/{slug}/epics/{epicSlug}": {
    expectedStatus: 403,
    reason: "project_member lacks project:write at RBAC guard",
    resolvePath: (x) => `/projects/${x.projectSlug}/epics/${x.epicSlug}`,
    body: () => ({ title: "PM Tamper" }),
  },
  "POST /projects/{slug}/epics/{epicSlug}/archive": {
    expectedStatus: 403,
    reason: "project_member lacks project:write at RBAC guard",
    resolvePath: (x) => `/projects/${x.projectSlug}/epics/${x.epicSlug}/archive`,
  },
  "GET /projects/{slug}/milestones": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for unassigned project",
    resolvePath: (x) => `/projects/${x.projectSlug}/milestones`,
  },
  "POST /projects/{slug}/milestones": {
    expectedStatus: 403,
    reason: "project_member lacks project:write at RBAC guard",
    resolvePath: (x) => `/projects/${x.projectSlug}/milestones`,
    body: () => ({ slug: "pm-tamper-ms", title: "PM Tamper" }),
  },
  "GET /projects/{slug}/milestones/{milestoneSlug}": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for unassigned project",
    resolvePath: (x) => `/projects/${x.projectSlug}/milestones/${x.milestoneSlug}`,
  },
  "PATCH /projects/{slug}/milestones/{milestoneSlug}": {
    expectedStatus: 403,
    reason: "project_member lacks project:write at RBAC guard",
    resolvePath: (x) => `/projects/${x.projectSlug}/milestones/${x.milestoneSlug}`,
    body: () => ({ title: "PM Tamper" }),
  },
  "POST /projects/{slug}/milestones/{milestoneSlug}/archive": {
    expectedStatus: 403,
    reason: "project_member lacks project:write at RBAC guard",
    resolvePath: (x) => `/projects/${x.projectSlug}/milestones/${x.milestoneSlug}/archive`,
  },
  "GET /projects/{slug}/sprints": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for unassigned project",
    resolvePath: (x) => `/projects/${x.projectSlug}/sprints`,
  },
  "POST /projects/{slug}/sprints": {
    expectedStatus: 403,
    reason: "project_member lacks project:write at RBAC guard",
    resolvePath: (x) => `/projects/${x.projectSlug}/sprints`,
    body: () => ({ name: "PM Tamper", startDate: "2026-12-01", endDate: "2026-12-14" }),
  },
  "GET /projects/{slug}/sprints/{number}": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for unassigned project",
    resolvePath: (x) => `/projects/${x.projectSlug}/sprints/${x.sprintNumber}`,
  },
  "PATCH /projects/{slug}/sprints/{number}": {
    expectedStatus: 403,
    reason: "project_member lacks project:write at RBAC guard",
    resolvePath: (x) => `/projects/${x.projectSlug}/sprints/${x.sprintNumber}`,
    body: () => ({ name: "PM Tamper" }),
  },
  "POST /projects/{slug}/sprints/{number}/transitions": {
    expectedStatus: 403,
    reason: "project_member lacks project:write at RBAC guard",
    resolvePath: (x) => `/projects/${x.projectSlug}/sprints/${x.sprintNumber}/transitions`,
    body: () => ({ to: "ACTIVE" }),
  },
  "GET /projects/{projectSlug}/tasks": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for unassigned project",
    resolvePath: (x) => `/projects/${x.projectSlug}/tasks`,
  },
  "GET /projects/{projectSlug}/tasks/{number}": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for unassigned project",
    resolvePath: (x) => `/projects/${x.projectSlug}/tasks/${x.taskNumber}`,
  },
  "POST /projects/{projectSlug}/tasks": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for unassigned project",
    resolvePath: (x) => `/projects/${x.projectSlug}/tasks`,
    body: () => ({ title: "PM Tamper Task" }),
  },
  "PATCH /projects/{projectSlug}/tasks/{number}": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for unassigned project",
    resolvePath: (x) => `/projects/${x.projectSlug}/tasks/${x.taskNumber}`,
    body: () => ({ title: "PM Tamper Task" }),
  },
  "POST /projects/{projectSlug}/tasks/{number}/transitions": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for unassigned project",
    resolvePath: (x) => `/projects/${x.projectSlug}/tasks/${x.taskNumber}/transitions`,
    body: () => ({ expectedFrom: "BACKLOG", to: "TODO" }),
  },
  "GET /projects/{projectSlug}/task-dependencies": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for unassigned project",
    resolvePath: (x) => `/projects/${x.projectSlug}/task-dependencies`,
  },
  "GET /projects/{projectSlug}/contracts": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for unassigned project",
    resolvePath: (x) => `/projects/${x.projectSlug}/contracts`,
  },
  "GET /projects/{projectSlug}/tasks/{number}/dependencies": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for unassigned project",
    resolvePath: (x) => `/projects/${x.projectSlug}/tasks/${x.taskNumber}/dependencies`,
  },
  "GET /projects/{projectSlug}/tasks/{number}/pull-requests": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for unassigned project",
    resolvePath: (x) => `/projects/${x.projectSlug}/tasks/${x.taskNumber}/pull-requests`,
  },
  "POST /projects/{projectSlug}/tasks/{number}/dependencies": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for unassigned project",
    resolvePath: (x) => `/projects/${x.projectSlug}/tasks/${x.task2Number}/dependencies`,
    body: (x) => ({ dependsOn: x.taskNumber }),
  },
  "DELETE /projects/{projectSlug}/tasks/{number}/dependencies": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for unassigned project",
    resolvePath: (x) => `/projects/${x.projectSlug}/tasks/${x.task2Number}/dependencies`,
    body: (x) => ({ dependsOn: x.taskNumber }),
  },
  "GET /projects/{projectSlug}/tasks/{number}/contract": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for unassigned project",
    resolvePath: (x) => `/projects/${x.projectSlug}/tasks/${x.taskNumber}/contract`,
  },
  "PUT /projects/{projectSlug}/tasks/{number}/contract": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for unassigned project",
    resolvePath: (x) => `/projects/${x.projectSlug}/tasks/${x.taskNumber}/contract`,
    body: () => ({
      version: 1,
      objective: "PM tamper contract",
      acceptanceCriteria: [{ id: "AC-1", text: "Tamper" }],
      allowedPaths: ["apps/api/**"],
      forbiddenPaths: [],
      testCommands: [["pnpm", "test"]],
      outOfScope: [],
    }),
  },
  "GET /projects/{projectSlug}/tasks/{number}/contract/prompt": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for unassigned project",
    resolvePath: (x) => `/projects/${x.projectSlug}/tasks/${x.taskNumber}/contract/prompt`,
  },
  "POST /projects/{projectSlug}/tasks/{number}/contract/approve": {
    expectedStatus: 404,
    reason: "verifyProjectScope runs before hasOrgWideAccess and returns 404 for unassigned project",
    resolvePath: (x) => `/projects/${x.projectSlug}/tasks/${x.taskNumber}/contract/approve`,
  },
  "DELETE /projects/{projectSlug}/tasks/{number}/contract/approve": {
    expectedStatus: 404,
    reason: "verifyProjectScope runs before hasOrgWideAccess and returns 404 for unassigned project",
    resolvePath: (x) => `/projects/${x.projectSlug}/tasks/${x.taskNumber}/contract/approve`,
  },
  "POST /projects/{projectSlug}/tasks/{number}/github-issue": {
    expectedStatus: 404,
    reason: "verifyProjectScope runs before hasOrgWideAccess and returns 404 for unassigned project",
    resolvePath: (x) => `/projects/${x.projectSlug}/tasks/${x.taskNumber}/github-issue`,
    body: (x) => ({ repoId: x.repoId }),
  },
  "GET /projects/{projectSlug}/tasks/{number}/activity": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for unassigned project",
    resolvePath: (x) => `/projects/${x.projectSlug}/tasks/${x.taskNumber}/activity`,
  },
  "POST /projects/{projectSlug}/tasks/{number}/comments": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for unassigned project",
    resolvePath: (x) => `/projects/${x.projectSlug}/tasks/${x.taskNumber}/comments`,
    body: () => ({ body: "PM tamper comment" }),
  },
  "GET /projects/{projectSlug}/tasks/{number}/reviews": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for unassigned project",
    resolvePath: (x) => `/projects/${x.projectSlug}/tasks/${x.taskNumber}/reviews`,
  },
  "POST /projects/{projectSlug}/tasks/{number}/pull-requests/{repoId}/{prNumber}/reviews": {
    expectedStatus: 404,
    reason: "verifyProjectScope runs before hasOrgWideAccess and returns 404 for unassigned project",
    resolvePath: (x) =>
      `/projects/${x.projectSlug}/tasks/${x.taskNumber}/pull-requests/${x.repoId}/${x.prNumber}/reviews`,
  },
  "POST /projects/{projectSlug}/tasks/{number}/reviews/{reviewId}/publish": {
    expectedStatus: 404,
    reason: "verifyProjectScope runs before hasOrgWideAccess and returns 404 for unassigned project",
    resolvePath: (x) =>
      `/projects/${x.projectSlug}/tasks/${x.taskNumber}/reviews/${x.reviewId}/publish`,
  },
  "POST /projects/{projectSlug}/tasks/{number}/reviews/{reviewId}/fix": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for unassigned project",
    resolvePath: (x) =>
      `/projects/${x.projectSlug}/tasks/${x.taskNumber}/reviews/${x.reviewId}/fix`,
    body: (x) => ({ workerSlug: x.workerSlug }),
  },
  "POST /projects/{projectSlug}/tasks/{number}/dispatch": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for unassigned project",
    resolvePath: (x) => `/projects/${x.projectSlug}/tasks/${x.taskNumber}/dispatch`,
    body: (x) => ({ workerSlug: x.workerSlug }),
  },
  "POST /projects/{projectSlug}/tasks/{number}/assisted-runs": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for unassigned project",
    resolvePath: (x) => `/projects/${x.projectSlug}/tasks/${x.taskNumber}/assisted-runs`,
    body: () => ({ tool: "claude_code" }),
  },
  "GET /projects/{projectSlug}/tasks/{number}/runs": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for unassigned project",
    resolvePath: (x) => `/projects/${x.projectSlug}/tasks/${x.taskNumber}/runs`,
  },
  "GET /runs/{id}": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for run belonging to unassigned project",
    resolvePath: (x) => `/runs/${x.runId}`,
  },
  "GET /runs/{id}/assisted-brief": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for run belonging to unassigned project",
    resolvePath: (x) => `/runs/${x.runId}/assisted-brief`,
  },
  "POST /runs/{id}/assisted-pr": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for run belonging to unassigned project",
    resolvePath: (x) => `/runs/${x.runId}/assisted-pr`,
    body: (x) => ({ prUrl: `https://github.com/${x.repoFullName}/pull/1` }),
  },
  "GET /runs/{id}/patch-proposals": {
    expectedStatus: 404,
    reason: "requireReadableRun uses verifyProjectScope, returns 404 for run belonging to unassigned project",
    resolvePath: (x) => `/runs/${x.runId}/patch-proposals`,
  },
  "POST /runs/{id}/cancel": {
    expectedStatus: 404,
    reason: "verifyProjectScope returns 404 for run belonging to unassigned project",
    resolvePath: (x) => `/runs/${x.runId}/cancel`,
  },
  "GET /runs/{id}/tool-approvals": {
    expectedStatus: 404,
    reason: "SDK-2a: verifyProjectScope returns 404 for run belonging to unassigned project",
    resolvePath: (x) => `/runs/${x.runId}/tool-approvals`,
  },
  "POST /runs/{id}/tool-approvals/{approvalId}/decision": {
    expectedStatus: 403,
    reason: "SDK-2a: project_member lacks run_tool_approval:decide at RBAC guard",
    resolvePath: (x) => `/runs/${x.runId}/tool-approvals/00000000-0000-4000-8000-000000000000/decision`,
    body: () => ({ decision: "deny" }),
  },
  "GET /runs/{id}/events": {
    expectedStatus: 404,
    reason: "SDK-2a: verifyProjectScope returns 404 for run belonging to unassigned project",
    resolvePath: (x) => `/runs/${x.runId}/events`,
  },
  "GET /runs/{id}/events/stream": {
    expectedStatus: 404,
    reason: "SDK-2a: verifyProjectScope returns 404 before any stream header is sent",
    resolvePath: (x) => `/runs/${x.runId}/events/stream`,
  },
  "GET /projects/{slug}/support-product": {
    expectedStatus: 403,
    reason: "project_member lacks support_product:read at RBAC guard",
    resolvePath: (x) => `/projects/${x.projectSlug}/support-product`,
  },
  "POST /projects/{slug}/support-product": {
    expectedStatus: 403,
    reason: "project_member lacks support_product:write at RBAC guard",
    resolvePath: (x) => `/projects/${x.projectSlug}/support-product`,
    body: () => ({ product_slug: "pm-tamper-prod", display_name: "PM Tamper" }),
  },
  "PATCH /projects/{slug}/support-product": {
    expectedStatus: 403,
    reason: "project_member lacks support_product:write at RBAC guard",
    resolvePath: (x) => `/projects/${x.projectSlug}/support-product`,
    body: () => ({ display_name: "PM Tamper" }),
  },
  "DELETE /projects/{slug}/support-product": {
    expectedStatus: 403,
    reason: "project_member lacks support_product:write at RBAC guard",
    resolvePath: (x) => `/projects/${x.projectSlug}/support-product`,
  },
  "GET /projects/{slug}/support-product/environments": {
    expectedStatus: 403,
    reason: "project_member lacks support_product:read at RBAC guard",
    resolvePath: (x) => `/projects/${x.projectSlug}/support-product/environments`,
  },
  "GET /projects/{slug}/support-product/environments/{env}": {
    expectedStatus: 403,
    reason: "project_member lacks support_product:read at RBAC guard",
    resolvePath: (x) => `/projects/${x.projectSlug}/support-product/environments/${x.supportEnv}`,
  },
  "POST /projects/{slug}/support-product/environments": {
    expectedStatus: 403,
    reason: "project_member lacks support_product:write at RBAC guard",
    resolvePath: (x) => `/projects/${x.projectSlug}/support-product/environments`,
    body: () => ({
      environment: "production",
      allowed_origins: ["https://pm-tamper.example.com"],
      identity_verification_secret_ref: "env:AIDEV_SECRET_SUPPORT_PM_TAMPER",
    }),
  },
  "PATCH /projects/{slug}/support-product/environments/{env}": {
    expectedStatus: 403,
    reason: "project_member lacks support_product:write at RBAC guard",
    resolvePath: (x) => `/projects/${x.projectSlug}/support-product/environments/${x.supportEnv}`,
    body: () => ({ allowed_origins: ["https://pm-tamper.example.com"] }),
  },
  "DELETE /projects/{slug}/support-product/environments/{env}": {
    expectedStatus: 403,
    reason: "project_member lacks support_product:write at RBAC guard",
    resolvePath: (x) => `/projects/${x.projectSlug}/support-product/environments/${x.supportEnv}`,
  },
  "GET /projects/{slug}/support-product/environments/{env}/releases": {
    expectedStatus: 403,
    reason: "project_member lacks support_product:read at RBAC guard",
    resolvePath: (x) =>
      `/projects/${x.projectSlug}/support-product/environments/${x.supportEnv}/releases`,
  },
  "POST /projects/{slug}/support-product/environments/{env}/releases": {
    expectedStatus: 403,
    reason: "project_member lacks support_product:write at RBAC guard",
    resolvePath: (x) =>
      `/projects/${x.projectSlug}/support-product/environments/${x.supportEnv}/releases`,
    body: () => ({
      release_version: "9.9.9",
      target_sha: "b".repeat(40),
      deployed_at: "2026-12-07T09:00:00Z",
    }),
  },
  "POST /projects/{slug}/docs-drafts": {
    expectedStatus: 403,
    reason: "project_member lacks docs_draft:generate at RBAC guard",
    resolvePath: (x) => `/projects/${x.projectSlug}/docs-drafts`,
    body: () => ({ releaseVersion: "1.0.0", targetSha: "a".repeat(40) }),
  },
  "GET /projects/{slug}/docs-drafts": {
    expectedStatus: 403,
    reason: "project_member lacks docs_draft:read at RBAC guard",
    resolvePath: (x) => `/projects/${x.projectSlug}/docs-drafts`,
  },
  "GET /projects/{slug}/docs-drafts/{id}": {
    expectedStatus: 403,
    reason: "project_member lacks docs_draft:read at RBAC guard",
    resolvePath: (x) =>
      `/projects/${x.projectSlug}/docs-drafts/00000000-0000-4000-8000-000000000001`,
  },
  "POST /projects/{slug}/docs-drafts/{id}/review": {
    expectedStatus: 403,
    reason: "project_member lacks docs_draft:review at RBAC guard",
    resolvePath: (x) =>
      `/projects/${x.projectSlug}/docs-drafts/00000000-0000-4000-8000-000000000001/review`,
    body: () => ({ contentDigest: `sha256:${"a".repeat(64)}` }),
  },
  "POST /projects/{slug}/docs-drafts/{id}/publish": {
    expectedStatus: 403,
    reason: "project_member lacks docs_draft:publish at RBAC guard",
    resolvePath: (x) =>
      `/projects/${x.projectSlug}/docs-drafts/00000000-0000-4000-8000-000000000001/publish`,
  },
};

export function isProjectScopedPath(path: string): boolean {
  return (
    path.startsWith("/projects/{slug}") ||
    path.startsWith("/projects/{projectSlug}") ||
    path === "/runs/{id}" ||
    path === "/runs/{id}/assisted-brief" ||
    path === "/runs/{id}/assisted-pr" ||
    path === "/runs/{id}/patch-proposals" ||
    path === "/runs/{id}/cancel" ||
    path.startsWith("/runs/{id}/tool-approvals") ||
    path.startsWith("/runs/{id}/events")
  );
}

export function getAllOperationKeys(): OperationKey[] {
  return API_OPERATIONS.map(opKey);
}
