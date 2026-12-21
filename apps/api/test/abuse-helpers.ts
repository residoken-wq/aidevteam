import { createPool, type Pool } from "@aidevteam/db";
import { createHash, randomBytes } from "node:crypto";
import type request from "supertest";
import { expect } from "vitest";
import type { GithubOAuthClient } from "../src/auth/github-client";
import { SESSION_COOKIE } from "../src/cookies";

export const ABUSE_ORIGIN = "https://cc.example.com";

export const noopGithubClient: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used");
  },
};

export function createAbuseTestPool(max = 10): Pool {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) {
    throw new Error("TEST_DATABASE_URL with a *_test database is required");
  }
  return createPool(url, { max });
}

export async function createSessionToken(
  pool: Pool,
  githubUserId: number,
  activeOrgSlug?: string,
): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  let activeOrgId: string | null = null;
  if (activeOrgSlug) {
    const orgRes = await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = $1", [activeOrgSlug]);
    activeOrgId = orgRes.rows[0]?.id ?? null;
  }
  await pool.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at, active_org_id)
     SELECT id, $2, now() + interval '1 hour', $3 FROM users WHERE github_user_id = $1`,
    [githubUserId, createHash("sha256").update(token).digest(), activeOrgId],
  );
  return token;
}

export function sessionCookieHeader(token: string): string {
  return `${SESSION_COOKIE}=${token}`;
}

export function extractCookieValue(res: request.Response, name: string): string | undefined {
  const raw = res.headers["set-cookie"] as unknown as string[] | undefined;
  const line = raw?.find((c) => c.startsWith(`${name}=`));
  return line?.split(";")[0]?.slice(name.length + 1);
}

export function extractSetCookieLine(res: request.Response, name: string): string {
  const raw = (res.headers["set-cookie"] as unknown as string[] | undefined) ?? [];
  return raw.find((c) => c.startsWith(`${name}=`)) ?? "";
}

const FORBIDDEN_LEAK_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: "postgres_uri", pattern: /postgres(?:ql)?:\/\//i },
  { label: "stack_frame", pattern: /\bat\s+[A-Za-z0-9_$.]+\s*\([^)]*\.(?:ts|js):\d+:\d+\)/ },
  { label: "source_path_unix", pattern: /\/(?:home|app|opt|srv|usr)\/[^\s"']*\.(?:ts|js)/i },
  { label: "source_path_win", pattern: /[A-Z]:\\[^\s"']*\.(?:ts|js)/i },
  { label: "sql_error", pattern: /\b(?:syntax error at or near|invalid input syntax|pg_catalog|SQLSTATE)\b/i },
  {
    label: "table_name",
    pattern: /\b(?:oauth_login_states|user_allowlist|role_bindings|github_webhook_deliveries|rate_limit_hits|audit_events)\b/,
  },
];

export function assertNoInfoLeak(res: request.Response, extraSecrets: readonly string[] = []): void {
  expect(res.headers["x-powered-by"]).toBeUndefined();
  const raw = typeof res.text === "string" && res.text.length > 0 ? res.text : JSON.stringify(res.body ?? "");
  for (const { label, pattern } of FORBIDDEN_LEAK_PATTERNS) {
    expect(raw, `response leaked ${label}`).not.toMatch(pattern);
  }
  for (const secret of extraSecrets) {
    expect(raw, "response leaked test secret").not.toContain(secret);
  }
}

export async function ensureFakeAbuseUser(
  pool: Pool,
  githubUserId: number,
  githubLogin: string,
): Promise<{ userId: string }> {
  await pool.query(
    "INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'fake abuse test user') ON CONFLICT DO NOTHING",
    [githubUserId],
  );
  await pool.query(
    "INSERT INTO users (github_user_id, github_login) VALUES ($1, $2) ON CONFLICT DO NOTHING",
    [githubUserId, githubLogin],
  );
  const res = await pool.query<{ id: string }>(
    "SELECT id FROM users WHERE github_user_id = $1 LIMIT 1",
    [githubUserId],
  );
  return { userId: res.rows[0]!.id };
}
