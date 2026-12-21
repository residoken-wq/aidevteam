import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Pool } from "pg";
import { DEFAULT_MIGRATIONS_DIR } from "../../src/migrate";

/**
 * Integration tests DESTROY the target database schema. To make pointing them at a real
 * database impossible by accident, the database name must end with "_test".
 */
export function testPool(): Pool {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL is required for integration tests (database name must end with _test)");
  const dbName = new URL(url).pathname.replace(/^\//, "");
  if (!/_test$/.test(dbName)) throw new Error("refusing to run: TEST_DATABASE_URL database name must end with _test");
  return new Pool({ connectionString: url, max: 5 });
}

export async function resetSchema(pool: Pool): Promise<void> {
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
}

export async function tableNames(pool: Pool): Promise<string[]> {
  const r = await pool.query<{ table_name: string }>(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name",
  );
  return r.rows.map((x) => x.table_name);
}

export const SHA40 = "a".repeat(40);
export const DIGEST = `sha256:${"b".repeat(64)}`;
export const COMMENT_URL = "https://github.com/example-org/example-repo/pull/12#issuecomment-1001";

const MIGRATION_FILE_RE = /^(\d{4})_([a-z0-9_]+)\.(up|down)\.sql$/;

/**
 * Create a temporary directory containing only migration files with version <= `version`.
 * Throws if `version` is not present in DEFAULT_MIGRATIONS_DIR.
 */
export function migrationsDirUpTo(version: string): string {
  const files = fs.readdirSync(DEFAULT_MIGRATIONS_DIR);
  const matching: { file: string; ver: string }[] = [];
  let foundTarget = false;

  for (const file of files) {
    const m = MIGRATION_FILE_RE.exec(file);
    if (!m) continue;
    const ver = m[1]!;
    if (ver === version) foundTarget = true;
    if (ver <= version) {
      matching.push({ file, ver });
    }
  }

  if (!foundTarget) {
    throw new Error(`migrationsDirUpTo: migration version ${version} not found in ${DEFAULT_MIGRATIONS_DIR}`);
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `aidevteam-mig-${version}-`));
  for (const { file } of matching) {
    fs.copyFileSync(path.join(DEFAULT_MIGRATIONS_DIR, file), path.join(dir, file));
  }
  return dir;
}

export function cleanupMigrationsDir(dir: string | undefined): void {
  if (!dir) return;
  fs.rmSync(dir, { recursive: true, force: true });
}
