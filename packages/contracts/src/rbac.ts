/**
 * RBAC for Release 0.1 — single source of truth in code. docs/governance/RBAC_MATRIX.md mirrors it
 * and a test fails if the two diverge. Default deny: anything not listed here is forbidden.
 * Approved by the session user on 26/11/2026 (DECISION_LOG D-2026-11-26-03); Owner confirmation pending.
 */
export const PERMISSIONS = [
  "dashboard:read",
  "org:read",
  "project:read",
  "project:write",
  "project:assign",
  "project:repo_link",
  "agent:read",
  "agent:write",
  "provider_account:read",
  "provider_account:write",
  "provider_account:license",
  "provider_account:usage_mode",
  "provider_secret:write",
  "worker:read",
  "worker:write",
  "task:read",
  "task:write",
  "dispatch:execute",
  "run:read",
  "run_tool_approval:decide",
  "approval:read",
  "audit:read",
  "member:read",
  "member:write",
  "support_product:read",
  "support_product:write",
  "support_ticket:read",
  "support_kb_proposal:read",
  "support_kb_proposal:create",
  "support_kb_proposal:review",
  "docs_draft:read",
  "docs_draft:generate",
  "docs_draft:review",
  "docs_draft:publish",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export const ROLE_KEYS = ["org_admin", "maintainer", "viewer", "project_member"] as const;
export type RoleKey = (typeof ROLE_KEYS)[number];

const READ_ONLY: Permission[] = [
  "dashboard:read",
  "org:read",
  "project:read",
  "agent:read",
  "provider_account:read",
  "worker:read",
  "task:read",
  "run:read",
  "approval:read",
  "support_product:read",
  "docs_draft:read",
];

const MAINTAINER: Permission[] = [
  ...READ_ONLY,
  "project:write",
  "agent:write",
  "provider_account:write",
  "worker:write",
  "task:write",
  "dispatch:execute",
  // D-2026-12-11-02: maintainer (and org_admin via inheritance) may read support tickets; viewer may not.
  "support_ticket:read",
  // D-2026-12-20-16: maintainer and org_admin may read/create KB edit proposals; viewer/project_member may not.
  "support_kb_proposal:read",
  "support_kb_proposal:create",
  // SDK-2a (ADR-013 §2.5): allow/deny a tool call of a running sdk_agent run. Maintainer (and org_admin via
  // inheritance) only; viewer and project_member may not.
  "run_tool_approval:decide",
  // P9-01 (Owner D-2026-12-29 Q3): maintainer and org_admin may generate and review docs drafts.
  "docs_draft:generate",
  "docs_draft:review",
];

const PROJECT_MEMBER: Permission[] = [
  "project:read",
  "agent:read",
  "worker:read",
  "task:read",
  "task:write",
  "dispatch:execute",
  "run:read",
];

export const ROLE_PERMISSIONS: Readonly<Record<RoleKey, ReadonlySet<Permission>>> = {
  org_admin: new Set<Permission>([
    ...MAINTAINER,
    "project:assign",
    "project:repo_link",
    "provider_account:license",
    "provider_account:usage_mode",
    "provider_secret:write",
    "audit:read",
    "member:read",
    "member:write",
    "support_product:write",
    // D-2026-12-20-16: only org_admin may approve/reject KB edit proposals.
    "support_kb_proposal:review",
    // P9-01 (Owner D-2026-12-29 Q3): only org_admin may publish docs drafts.
    "docs_draft:publish",
  ]),
  maintainer: new Set<Permission>(MAINTAINER),
  viewer: new Set<Permission>(READ_ONLY),
  project_member: new Set<Permission>(PROJECT_MEMBER),
};

/**
 * Platform permissions (P2-03) belong to operator-granted platform admins (table platform_admins), not to org
 * roles. They cover managing orgs themselves and grant nothing inside an org. Mirrored in RBAC_MATRIX.md §2.
 */
export const PLATFORM_PERMISSIONS = ["platform:org:read", "platform:org:write"] as const;
export type PlatformPermission = (typeof PLATFORM_PERMISSIONS)[number];

export function isRoleKey(value: string): value is RoleKey {
  return (ROLE_KEYS as readonly string[]).includes(value);
}

/** Union of permissions for the given role keys. Unknown keys contribute nothing (default deny). */
export function permissionsFor(roleKeys: readonly string[]): Set<Permission> {
  const out = new Set<Permission>();
  for (const key of roleKeys) {
    if (!isRoleKey(key)) continue;
    for (const p of ROLE_PERMISSIONS[key]) out.add(p);
  }
  return out;
}
