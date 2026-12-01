import type { Pool } from "pg";

/**
 * FAKE seed data for development and tests only.
 * GitHub user ids in the 900000000 range and "test-" logins make it obvious the data is not real.
 */
export const SEED = {
  orgs: [
    { slug: "org-test-a", name: "Org Test A" },
    { slug: "org-test-b", name: "Org Test B" },
  ],
  users: [
    { githubUserId: 900000001, githubLogin: "test-user-01" },
    { githubUserId: 900000002, githubLogin: "test-user-02" },
  ],
  project: {
    orgSlug: "org-test-a",
    slug: "example-project",
    name: "Example Project",
    description: "Fake seeded project for development and tests",
  },
  githubRepo: {
    id: 9000000901,
    fullName: "example-org/example-repo",
    defaultBranch: "main",
  },
} as const;

const SEED_BASE_SHA = "0000000000000000000000000000000000000000";
const SEED_PR1_HEAD_SHA = "1111111111111111111111111111111111111111";
const SEED_PR2_HEAD_SHA = "2222222222222222222222222222222222222222";

export function assertSeedAllowed(env: NodeJS.ProcessEnv = process.env): void {
  if (env.NODE_ENV === "production") throw new Error("refusing to seed fake data when NODE_ENV=production");
}

/** Idempotent: running twice inserts nothing new. */
export async function seed(pool: Pool, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  assertSeedAllowed(env);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const o of SEED.orgs) {
      await client.query("INSERT INTO orgs (slug, name) VALUES ($1, $2) ON CONFLICT (slug) DO NOTHING", [o.slug, o.name]);
    }
    for (const u of SEED.users) {
      await client.query("INSERT INTO users (github_user_id, github_login) VALUES ($1, $2) ON CONFLICT (github_user_id) DO NOTHING", [
        u.githubUserId,
        u.githubLogin,
      ]);
      await client.query("INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, $2) ON CONFLICT (github_user_id) DO NOTHING", [
        u.githubUserId,
        "fake seed user",
      ]);
    }

    const orgRes = await client.query<{ id: string }>("SELECT id FROM orgs WHERE slug = $1", [SEED.project.orgSlug]);
    const orgId = orgRes.rows[0]?.id;
    if (orgId) {
      await client.query(
        "INSERT INTO projects (org_id, slug, name, description) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING",
        [orgId, SEED.project.slug, SEED.project.name, SEED.project.description],
      );
      const projRes = await client.query<{ id: string }>("SELECT id FROM projects WHERE org_id = $1 AND slug = $2", [
        orgId,
        SEED.project.slug,
      ]);
      const projectId = projRes.rows[0]?.id;

      await client.query(
        `INSERT INTO github_repositories (id, full_name, private, archived, default_branch)
         VALUES ($1, $2, false, false, $3)
         ON CONFLICT DO NOTHING`,
        [SEED.githubRepo.id, SEED.githubRepo.fullName, SEED.githubRepo.defaultBranch],
      );

      if (projectId) {
        await client.query(
          "INSERT INTO project_repositories (org_id, project_id, repo_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
          [orgId, projectId, SEED.githubRepo.id],
        );
      }

      await client.query(
        `INSERT INTO github_pull_requests (
           repo_id, number, gh_id, title, state, merged, draft,
           head_ref, head_sha, base_ref, base_sha, author_login, html_url, gh_updated_at
         )
         VALUES
           ($1, 1, 9000000911, 'feat: example open pull request', 'open', false, false,
            'feat/example-1', $2, 'main', $3, 'test-user-01',
            'https://github.com/example-org/example-repo/pull/1', '2026-12-01T10:00:00Z'),
           ($1, 2, 9000000912, 'fix: example merged pull request', 'closed', true, false,
            'fix/example-2', $4, 'main', $3, 'test-user-02',
            'https://github.com/example-org/example-repo/pull/2', '2026-12-01T09:00:00Z')
         ON CONFLICT DO NOTHING`,
        [SEED.githubRepo.id, SEED_PR1_HEAD_SHA, SEED_BASE_SHA, SEED_PR2_HEAD_SHA],
      );

      await client.query(
        `INSERT INTO github_check_runs (
           id, repo_id, head_sha, name, status, conclusion, app_id, app_slug, started_at, completed_at
         )
         VALUES
           (9000000921, $1, $2, 'ci', 'completed', 'success', 9000000931, 'example-app',
            '2026-12-01T09:58:00Z', '2026-12-01T09:59:00Z'),
           (9000000922, $1, $2, 'claude-review', 'completed', 'failure', 9000000931, 'example-app',
            '2026-12-01T09:58:30Z', '2026-12-01T09:59:30Z')
         ON CONFLICT DO NOTHING`,
        [SEED.githubRepo.id, SEED_PR1_HEAD_SHA],
      );

      await client.query(
        `INSERT INTO github_commit_statuses (id, repo_id, sha, context, state, gh_updated_at)
         VALUES (9000000941, $1, $2, 'ci/example-status', 'success', '2026-12-01T09:59:45Z')
         ON CONFLICT DO NOTHING`,
        [SEED.githubRepo.id, SEED_PR1_HEAD_SHA],
      );
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
