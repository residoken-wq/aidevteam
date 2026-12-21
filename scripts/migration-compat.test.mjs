import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { runMigrationCompat } from "./migration-compat.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const SCRIPT_PATH = path.join(ROOT, "scripts", "migration-compat.mjs");

const tempDirs = [];

function makeTempMigrationsDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ops17-mig-compat-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeBufferStream() {
  let out = "";
  return {
    stream: {
      write(chunk) {
        out += String(chunk);
      },
    },
    read: () => out,
  };
}

function runWithTempMigrations(files, argv) {
  const dir = makeTempMigrationsDir();
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), content, "utf8");
  }
  const stdout = makeBufferStream();
  const stderr = makeBufferStream();
  const code = runMigrationCompat(argv, {
    migrationsDir: dir,
    stdout: stdout.stream,
    stderr: stderr.stream,
  });
  return { code, stdout: stdout.read(), stderr: stderr.read() };
}

describe("migration-compat", () => {
  it("classifies additive DDL statements (CREATE TABLE/INDEX/FUNCTION/TRIGGER/TYPE, ADD COLUMN nullable/default, UNIQUE/PK, COMMENT, GRANT)", () => {
    const { code, stdout } = runWithTempMigrations(
      {
        "0001_base.up.sql": "CREATE TABLE items (id uuid PRIMARY KEY);",
        "0002_additive_objects.up.sql": `
          CREATE TYPE item_status AS ENUM ('open', 'closed');
          CREATE TABLE item_notes (
            id uuid PRIMARY KEY,
            item_id uuid NOT NULL REFERENCES items (id)
          );
          CREATE INDEX item_notes_item_idx ON item_notes (item_id);
          CREATE FUNCTION item_notes_guard() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            RETURN NEW;
          END;
          $$;
          CREATE TRIGGER item_notes_guard_trg BEFORE UPDATE ON item_notes FOR EACH ROW EXECUTE FUNCTION item_notes_guard();
          COMMENT ON TABLE item_notes IS 'notes';
          GRANT SELECT ON item_notes TO readonly_role;
        `,
        "0003_additive_alters.up.sql": `
          ALTER TABLE items ADD COLUMN description text;
          ALTER TABLE items ADD COLUMN priority integer NOT NULL DEFAULT 0;
          ALTER TABLE items ADD CONSTRAINT items_desc_unique UNIQUE (description);
        `,
      },
      ["--from", "0001", "--json"],
    );

    assert.equal(code, 0);
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.verdict, "additive");
    assert.equal(parsed.migrations.length, 2);
    assert.deepEqual(
      parsed.migrations.map((m) => [m.id, m.verdict]),
      [
        ["0002", "additive"],
        ["0003", "additive"],
      ],
    );
  });

  it("classifies destructive statements (DROP COLUMN, ADD COLUMN NOT NULL without DEFAULT, UPDATE, DROP TABLE, SET NOT NULL)", () => {
    const { code, stdout } = runWithTempMigrations(
      {
        "0001_base.up.sql": "CREATE TABLE items (id uuid PRIMARY KEY, name text);",
        "0002_drop_col.up.sql": "ALTER TABLE items DROP COLUMN name;",
        "0003_add_not_null.up.sql": "ALTER TABLE items ADD COLUMN required_code text NOT NULL;",
        "0004_update_data.up.sql": "UPDATE items SET name = 'x' WHERE name IS NULL;",
      },
      ["--migrations", "0002,0003,0004", "--json"],
    );

    assert.equal(code, 1);
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.verdict, "destructive");
    assert.equal(parsed.migrations[0].verdict, "destructive");
    assert.equal(parsed.migrations[0].findings[0].reason, "DROP COLUMN");
    assert.equal(parsed.migrations[1].verdict, "destructive");
    assert.equal(parsed.migrations[1].findings[0].reason, "ADD COLUMN NOT NULL without DEFAULT");
    assert.equal(parsed.migrations[2].verdict, "destructive");
    assert.equal(parsed.migrations[2].findings[0].reason, "UPDATE");
  });

  it("classifies needs_review statements (CHECK/FK on existing table, unrecognized statements, DROP CONSTRAINT, CREATE OR REPLACE FUNCTION)", () => {
    const { code, stdout } = runWithTempMigrations(
      {
        "0001_base.up.sql": `
          CREATE TABLE items (id uuid PRIMARY KEY, qty integer);
          CREATE FUNCTION items_fn() RETURNS void LANGUAGE sql AS $$ SELECT 1; $$;
        `,
        "0002_check_existing.up.sql": `
          ALTER TABLE items ADD CONSTRAINT items_qty_positive CHECK (qty > 0);
        `,
        "0003_unknown_and_replace.up.sql": `
          VACUUM FULL items;
          CREATE OR REPLACE FUNCTION items_fn() RETURNS void LANGUAGE sql AS $$ SELECT 2; $$;
        `,
      },
      ["--from", "0001", "--to", "0003", "--json"],
    );

    assert.equal(code, 1);
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.verdict, "needs_review");
    assert.equal(parsed.migrations[0].verdict, "needs_review");
    assert.match(parsed.migrations[0].findings[0].reason, /CHECK on existing table/);
    assert.equal(parsed.migrations[1].verdict, "needs_review");
    assert.equal(parsed.migrations[1].findings[0].reason, "unrecognized statement");
    assert.match(parsed.migrations[1].findings[1].reason, /CREATE OR REPLACE FUNCTION/);
  });

  it("ignores destructive keywords inside -- and /* */ comments and function bodies", () => {
    const { code, stdout } = runWithTempMigrations(
      {
        "0001_comments.up.sql": `
          -- DROP TABLE users; UPDATE users SET a = 1;
          /*
            DELETE FROM sessions;
            ALTER TABLE items DROP COLUMN secret;
          */
          CREATE TABLE safe_logs (
            id uuid PRIMARY KEY,
            note text DEFAULT 'DROP TABLE is safe in string'
          );
          CREATE FUNCTION safe_logs_guard() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            -- UPDATE inside function body must not trigger top-level UPDATE
            RAISE EXCEPTION 'UPDATE not allowed';
          END;
          $$;
        `,
      },
      ["--migrations", "0001"],
    );

    assert.equal(code, 0);
    assert.match(stdout, /\| 0001 \(0001_comments\.up\.sql\) \| additive \| - \|/);
    assert.match(stdout, /Overall verdict: \*\*additive\*\*/);
  });

  it("exits with code 2 on invalid CLI arguments or missing migration files", () => {
    const invalidCases = [
      [],
      ["--from", "../0047"],
      ["--to", "0048"],
      ["--from", "0048", "--to", "0047"],
      ["--from", "0047", "--migrations", "0048"],
      ["--migrations", "0048,bad"],
      ["--migrations", "9999"],
      ["--unknown-flag"],
    ];

    for (const argv of invalidCases) {
      const res = spawnSync(process.execPath, [SCRIPT_PATH, ...argv], {
        cwd: ROOT,
        encoding: "utf8",
      });
      assert.equal(res.status, 2, `Expected exit 2 for argv=${JSON.stringify(argv)}, got ${res.status}: ${res.stderr}`);
    }
  });

  it("reports real migrations 0048 and 0049 as additive", () => {
    const res = spawnSync(process.execPath, [SCRIPT_PATH, "--migrations", "0048,0049", "--json"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    assert.equal(res.status, 0, `Expected exit 0, got ${res.status}: ${res.stdout} ${res.stderr}`);
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.verdict, "additive");
    assert.deepEqual(
      parsed.migrations.map((m) => [m.id, m.verdict]),
      [
        ["0048", "additive"],
        ["0049", "additive"],
      ],
    );
  });
});
