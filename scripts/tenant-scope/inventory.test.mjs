import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { analyzeSqlTemplate, extractTemplateLiterals, scanFileContent, scanRepo } from "./inventory.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = path.join(__dirname, "inventory.mjs");

test("extractTemplateLiterals preserves line numbers and ignores comments/strings", () => {
  const src = [
    "// `SELECT * FROM ignored_comment`",
    "const s = '`SELECT * FROM ignored_string`';",
    "const q = `",
    "  SELECT id FROM tasks WHERE org_id = $1",
    "`;",
  ].join("\n");

  const lits = extractTemplateLiterals(src);
  assert.equal(lits.length, 1);
  assert.equal(lits[0].line, 3);
  assert.match(lits[0].text, /SELECT id FROM tasks/);
});

test("analyzeSqlTemplate detects org_id condition, org_id join, and missing org_id", () => {
  const withWhere = analyzeSqlTemplate("SELECT id FROM tasks WHERE id = $1 AND org_id = $2");
  assert.equal(withWhere.operation, "SELECT");
  assert.equal(withWhere.table, "tasks");
  assert.equal(withWhere.hasOrgIdCondition, true);
  assert.equal(withWhere.hasOrgIdJoin, false);

  const withJoin = analyzeSqlTemplate(
    "SELECT r.id FROM runs r JOIN tasks t ON t.id = r.task_id AND t.org_id = r.org_id WHERE r.id = $1",
  );
  assert.equal(withJoin.operation, "SELECT");
  assert.equal(withJoin.table, "runs");
  assert.equal(withJoin.hasOrgIdCondition, false);
  assert.equal(withJoin.hasOrgIdJoin, true);

  const unscoped = analyzeSqlTemplate("UPDATE worker_instances SET last_seen_at = now() WHERE id = $1");
  assert.equal(unscoped.operation, "UPDATE");
  assert.equal(unscoped.table, "worker_instances");
  assert.equal(unscoped.hasOrgIdCondition, false);
  assert.equal(unscoped.hasOrgIdJoin, false);

  const insertScoped = analyzeSqlTemplate("INSERT INTO audit_logs (id, org_id, action) VALUES ($1, $2, $3)");
  assert.equal(insertScoped.operation, "INSERT");
  assert.equal(insertScoped.table, "audit_logs");
  assert.equal(insertScoped.hasOrgIdCondition, true);

  const nonSql = analyzeSqlTemplate("DELETE /api/tasks/${id}");
  assert.equal(nonSql, null);
});

test("scanFileContent and scanRepo work on fixture directory and --json CLI", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tenant-inv-"));
  try {
    const apiSrc = path.join(tmpDir, "apps", "api", "src", "runs");
    const pkgSrc = path.join(tmpDir, "packages", "db", "src");
    fs.mkdirSync(apiSrc, { recursive: true });
    fs.mkdirSync(pkgSrc, { recursive: true });

    fs.writeFileSync(
      path.join(apiSrc, "queue.ts"),
      [
        "export async function claim() {",
        "  return db.query(`SELECT id FROM runs WHERE status = 'QUEUED'`);",
        "}",
      ].join("\n"),
      "utf8",
    );
    fs.writeFileSync(
      path.join(apiSrc, "queue.test.ts"),
      "const q = `SELECT id FROM ignored_test_table`;\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(pkgSrc, "repo.ts"),
      "export const sql = `DELETE FROM tasks WHERE id = $1 AND org_id = $2`;\n",
      "utf8",
    );

    const direct = scanFileContent("apps/api/src/runs/queue.ts", "const q = `SELECT id FROM runs`;");
    assert.equal(direct.length, 1);
    assert.equal(direct[0].table, "runs");

    const report = scanRepo(tmpDir);
    assert.equal(report.scannedFiles, 2);
    assert.equal(report.totalQueries, 2);
    assert.equal(report.withoutOrgIdCondition, 1);
    assert.equal(report.withoutOrgIdAny, 1);

    const stdout = execFileSync(process.execPath, [SCRIPT_PATH, "--root", tmpDir, "--json"], {
      encoding: "utf8",
    });
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.totalQueries, 2);
    assert.equal(parsed.queries[0].file, "apps/api/src/runs/queue.ts");
    assert.equal(parsed.queries[0].line, 2);
    assert.equal(parsed.queries[0].hasOrgIdCondition, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
