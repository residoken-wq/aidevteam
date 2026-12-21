#!/usr/bin/env node
/**
 * Check whether SQL up-migrations in packages/db/migrations are backward-compatible (additive).
 * Read-only: does not access the network or database.
 *
 * Usage:
 *   node scripts/migration-compat.mjs --from 0047 [--to 0049] [--json]
 *   node scripts/migration-compat.mjs --migrations 0048,0049 [--json]
 *
 * Exit codes:
 *   0: all selected migrations are additive
 *   1: at least one migration has needs_review or destructive statements
 *   2: invalid arguments or missing migration files
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DEFAULT_MIGRATIONS_DIR = path.join(ROOT, "packages", "db", "migrations");

const MIGRATION_ID_RE = /^\d{4}$/;
const MIGRATION_LIST_RE = /^\d{4}(?:,\d{4})*$/;
const MIGRATION_FILE_RE = /^(\d{4})_([a-zA-Z0-9_.-]+)\.up\.sql$/;

const VERDICT_RANK = {
  additive: 0,
  needs_review: 1,
  destructive: 2,
};

function maxVerdict(a, b) {
  return VERDICT_RANK[a] >= VERDICT_RANK[b] ? a : b;
}

function normalizeIdentifier(raw) {
  if (!raw) return "";
  const cleaned = raw.trim().replace(/"/g, "").toLowerCase();
  const parts = cleaned.split(".");
  return parts[parts.length - 1];
}

/**
 * Strip `--` and nested `/* ... * /` comments while preserving newlines,
 * and split into top-level SQL statements respecting single quotes,
 * double quotes, and PostgreSQL dollar-quoted strings ($tag$...$tag$).
 */
export function parseSqlStatements(sql) {
  const statements = [];
  let line = 1;
  let stmtRaw = "";
  let stmtTop = "";
  let stmtStartLine = null;

  const pushChar = (rawCh, topCh, chLine) => {
    if (stmtStartLine === null && !/\s/.test(rawCh)) {
      stmtStartLine = chLine;
    }
    if (stmtStartLine !== null) {
      stmtRaw += rawCh;
      stmtTop += topCh;
    }
  };

  const flushStatement = () => {
    const trimmedRaw = stmtRaw.trim();
    const trimmedTop = stmtTop.trim();
    if (trimmedRaw.length > 0) {
      statements.push({
        line: stmtStartLine ?? line,
        raw: trimmedRaw,
        topLevel: trimmedTop,
      });
    }
    stmtRaw = "";
    stmtTop = "";
    stmtStartLine = null;
  };

  let i = 0;
  const n = sql.length;

  while (i < n) {
    const ch = sql[i];
    const next = i + 1 < n ? sql[i + 1] : "";

    // Line comment: -- ... \n
    if (ch === "-" && next === "-") {
      i += 2;
      while (i < n && sql[i] !== "\n") {
        i++;
      }
      if (i < n && sql[i] === "\n") {
        if (stmtStartLine !== null) {
          stmtRaw += "\n";
          stmtTop += "\n";
        }
        line++;
        i++;
      }
      continue;
    }

    // Block comment: /* ... */ (supports nesting in PostgreSQL)
    if (ch === "/" && next === "*") {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (sql[i] === "/" && sql[i + 1] === "*") {
          depth++;
          i += 2;
        } else if (sql[i] === "*" && sql[i + 1] === "/") {
          depth--;
          i += 2;
        } else {
          if (sql[i] === "\n") {
            if (stmtStartLine !== null) {
              stmtRaw += "\n";
              stmtTop += "\n";
            }
            line++;
          }
          i++;
        }
      }
      if (stmtStartLine !== null) {
        stmtRaw += " ";
        stmtTop += " ";
      }
      continue;
    }

    // Single-quoted string: '...' (with '' escape, or \' in E'...')
    if (ch === "'") {
      const isEscapedString = i > 0 && (sql[i - 1] === "E" || sql[i - 1] === "e");
      const startLine = line;
      let str = "'";
      i++;
      while (i < n) {
        const c = sql[i];
        str += c;
        if (c === "\n") line++;
        if (isEscapedString && c === "\\" && i + 1 < n) {
          i++;
          str += sql[i];
          if (sql[i] === "\n") line++;
          i++;
          continue;
        }
        if (c === "'") {
          if (i + 1 < n && sql[i + 1] === "'") {
            i++;
            str += "'";
            i++;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      pushChar(str, "''", startLine);
      continue;
    }

    // Double-quoted identifier: "..."
    if (ch === '"') {
      const startLine = line;
      let ident = '"';
      i++;
      while (i < n) {
        const c = sql[i];
        ident += c;
        if (c === "\n") line++;
        if (c === '"') {
          if (i + 1 < n && sql[i + 1] === '"') {
            i++;
            ident += '"';
            i++;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      pushChar(ident, ident, startLine);
      continue;
    }

    // Dollar-quoted string: $tag$...$tag$
    if (ch === "$") {
      const rest = sql.slice(i);
      const tagMatch = rest.match(/^\$([A-Za-z_][A-Za-z0-9_]*)?\$/);
      if (tagMatch) {
        const tag = tagMatch[0];
        const startLine = line;
        const closeIdx = sql.indexOf(tag, i + tag.length);
        if (closeIdx !== -1) {
          const fullDollar = sql.slice(i, closeIdx + tag.length);
          for (let k = 0; k < fullDollar.length; k++) {
            if (fullDollar[k] === "\n") line++;
          }
          pushChar(fullDollar, "$$ $$", startLine);
          i = closeIdx + tag.length;
          continue;
        }
      }
    }

    // Statement terminator
    if (ch === ";") {
      flushStatement();
      i++;
      continue;
    }

    if (ch === "\n") {
      if (stmtStartLine !== null) {
        stmtRaw += "\n";
        stmtTop += "\n";
      }
      line++;
      i++;
      continue;
    }

    pushChar(ch, ch, line);
    i++;
  }

  flushStatement();
  return statements;
}

/**
 * Split comma-separated ALTER TABLE actions at parenthesis depth 0.
 */
function splitTopLevelCommas(text) {
  const parts = [];
  let depth = 0;
  let current = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "(") depth++;
    else if (ch === ")" && depth > 0) depth--;
    else if (ch === "," && depth === 0) {
      if (current.trim()) parts.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function classifyAlterTableAction(action, tableName, createdTables) {
  const norm = action.replace(/\s+/g, " ").trim();

  // DROP COLUMN
  if (/^DROP\s+COLUMN\b/i.test(norm)) {
    return { verdict: "destructive", reason: "DROP COLUMN" };
  }
  // DROP CONSTRAINT
  if (/^DROP\s+CONSTRAINT\b/i.test(norm)) {
    return { verdict: "needs_review", reason: "DROP CONSTRAINT" };
  }
  // RENAME
  if (/^RENAME\b/i.test(norm)) {
    return { verdict: "destructive", reason: "RENAME" };
  }
  // ALTER [COLUMN] ... TYPE / SET NOT NULL
  if (/^ALTER\s+(?:COLUMN\s+)?(?:"[^"]+"|[a-zA-Z_][a-zA-Z0-9_]*)\s+(?:SET\s+DATA\s+)?TYPE\b/i.test(norm)) {
    return { verdict: "destructive", reason: "ALTER COLUMN ... TYPE" };
  }
  if (/^ALTER\s+(?:COLUMN\s+)?(?:"[^"]+"|[a-zA-Z_][a-zA-Z0-9_]*)\s+SET\s+NOT\s+NULL\b/i.test(norm)) {
    return { verdict: "destructive", reason: "ALTER COLUMN ... SET NOT NULL" };
  }
  // ADD [COLUMN]
  if (/^ADD\s+COLUMN\b/i.test(norm)) {
    const hasNotNull = /\bNOT\s+NULL\b/i.test(norm);
    const hasDefault = /\bDEFAULT\b/i.test(norm);
    if (hasNotNull && !hasDefault) {
      return { verdict: "destructive", reason: "ADD COLUMN NOT NULL without DEFAULT" };
    }
    return { verdict: "additive", reason: "ADD COLUMN (nullable or with DEFAULT)" };
  }
  // ADD CONSTRAINT ...
  const addConstraintMatch = norm.match(
    /^ADD\s+CONSTRAINT\s+(?:"[^"]+"|[a-zA-Z_][a-zA-Z0-9_]*)\s+(CHECK|FOREIGN\s+KEY|UNIQUE|PRIMARY\s+KEY)\b/i,
  );
  if (addConstraintMatch) {
    const kind = addConstraintMatch[1].toUpperCase().replace(/\s+/g, " ");
    if (kind === "UNIQUE" || kind === "PRIMARY KEY") {
      return { verdict: "additive", reason: `ADD CONSTRAINT ${kind}` };
    }
    if (createdTables.has(tableName)) {
      return { verdict: "additive", reason: `ADD CONSTRAINT ${kind} on new table` };
    }
    return { verdict: "needs_review", reason: `ADD CONSTRAINT ${kind} on existing table` };
  }
  // Unnamed ADD CHECK / ADD FOREIGN KEY
  const addUnnamedMatch = norm.match(/^ADD\s+(CHECK|FOREIGN\s+KEY|UNIQUE|PRIMARY\s+KEY)\b/i);
  if (addUnnamedMatch) {
    const kind = addUnnamedMatch[1].toUpperCase().replace(/\s+/g, " ");
    if (kind === "UNIQUE" || kind === "PRIMARY KEY") {
      return { verdict: "additive", reason: `ADD ${kind}` };
    }
    if (createdTables.has(tableName)) {
      return { verdict: "additive", reason: `ADD ${kind} on new table` };
    }
    return { verdict: "needs_review", reason: `ADD ${kind} on existing table` };
  }

  return { verdict: "needs_review", reason: "unrecognized ALTER TABLE action" };
}

function summarizeSql(raw) {
  const oneLine = raw.replace(/\s+/g, " ").trim();
  return oneLine.length > 90 ? `${oneLine.slice(0, 87)}...` : oneLine;
}

export function classifyStatement(stmt, context = {}) {
  const createdTables = context.createdTables ?? new Set();
  const priorFunctions = context.priorFunctions ?? new Set();
  const norm = stmt.topLevel.replace(/\s+/g, " ").trim();

  // Destructive top-level statements
  if (/^DROP\s+TABLE\b/i.test(norm)) {
    return { verdict: "destructive", reason: "DROP TABLE" };
  }
  if (/^DROP\s+TYPE\b/i.test(norm)) {
    return { verdict: "destructive", reason: "DROP TYPE" };
  }
  if (/^DROP\s+FUNCTION\b/i.test(norm)) {
    return { verdict: "destructive", reason: "DROP FUNCTION" };
  }
  if (/^TRUNCATE\b/i.test(norm)) {
    return { verdict: "destructive", reason: "TRUNCATE" };
  }
  if (/^DELETE\s+FROM\b/i.test(norm)) {
    return { verdict: "destructive", reason: "DELETE FROM" };
  }
  if (/^UPDATE\b/i.test(norm)) {
    return { verdict: "destructive", reason: "UPDATE" };
  }

  // Needs review top-level statements
  if (/^DROP\s+INDEX\b/i.test(norm)) {
    return { verdict: "needs_review", reason: "DROP INDEX" };
  }
  if (/^DROP\s+TRIGGER\b/i.test(norm)) {
    return { verdict: "needs_review", reason: "DROP TRIGGER" };
  }

  // ALTER TABLE
  const alterTableMatch = norm.match(
    /^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?((?:"[^"]+"|[a-zA-Z_][a-zA-Z0-9_]*)(?:\.(?:"[^"]+"|[a-zA-Z_][a-zA-Z0-9_]*))?)\s+(.+)$/i,
  );
  if (alterTableMatch) {
    const tableName = normalizeIdentifier(alterTableMatch[1]);
    const actions = splitTopLevelCommas(alterTableMatch[2]);
    let worstVerdict = "additive";
    const reasons = [];
    for (const action of actions) {
      const res = classifyAlterTableAction(action, tableName, createdTables);
      worstVerdict = maxVerdict(worstVerdict, res.verdict);
      if (res.verdict !== "additive") {
        reasons.push(res.reason);
      }
    }
    return {
      verdict: worstVerdict,
      reason: reasons.length > 0 ? reasons.join("; ") : "additive ALTER TABLE",
    };
  }

  // ALTER INDEX / TYPE ... RENAME
  if (/^ALTER\s+(?:INDEX|TYPE)\b.*\bRENAME\b/i.test(norm)) {
    return { verdict: "destructive", reason: "RENAME" };
  }

  // CREATE TABLE
  const createTableMatch = norm.match(
    /^CREATE\s+(?:(?:TEMP|TEMPORARY|UNLOGGED)\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?((?:"[^"]+"|[a-zA-Z_][a-zA-Z0-9_]*)(?:\.(?:"[^"]+"|[a-zA-Z_][a-zA-Z0-9_]*))?)\b/i,
  );
  if (createTableMatch) {
    createdTables.add(normalizeIdentifier(createTableMatch[1]));
    return { verdict: "additive", reason: "CREATE TABLE" };
  }

  // CREATE [UNIQUE] INDEX [CONCURRENTLY]
  if (/^CREATE\s+(?:UNIQUE\s+)?INDEX\b/i.test(norm)) {
    return { verdict: "additive", reason: "CREATE INDEX" };
  }

  // CREATE [OR REPLACE] FUNCTION
  const createFnMatch = norm.match(
    /^CREATE\s+(OR\s+REPLACE\s+)?FUNCTION\s+((?:"[^"]+"|[a-zA-Z_][a-zA-Z0-9_]*)(?:\.(?:"[^"]+"|[a-zA-Z_][a-zA-Z0-9_]*))?)\s*\(/i,
  );
  if (createFnMatch) {
    const isOrReplace = Boolean(createFnMatch[1]);
    const fnName = normalizeIdentifier(createFnMatch[2]);
    if (isOrReplace && (priorFunctions.has(fnName) || priorFunctions.size === 0)) {
      return { verdict: "needs_review", reason: `CREATE OR REPLACE FUNCTION ${fnName}` };
    }
    if (isOrReplace) {
      return { verdict: "needs_review", reason: `CREATE OR REPLACE FUNCTION ${fnName}` };
    }
    priorFunctions.add(fnName);
    return { verdict: "additive", reason: "CREATE FUNCTION" };
  }

  // CREATE [CONSTRAINT] TRIGGER
  if (/^CREATE\s+(?:CONSTRAINT\s+)?TRIGGER\b/i.test(norm)) {
    return { verdict: "additive", reason: "CREATE TRIGGER" };
  }

  // CREATE TYPE
  if (/^CREATE\s+TYPE\b/i.test(norm)) {
    return { verdict: "additive", reason: "CREATE TYPE" };
  }

  // COMMENT ON
  if (/^COMMENT\s+ON\b/i.test(norm)) {
    return { verdict: "additive", reason: "COMMENT ON" };
  }

  // GRANT
  if (/^GRANT\b/i.test(norm)) {
    return { verdict: "additive", reason: "GRANT" };
  }

  // Fail closed on anything unrecognized
  return { verdict: "needs_review", reason: "unrecognized statement" };
}

export function analyzeMigrationSql(sql, context = {}) {
  const createdTables = context.createdTables ?? new Set();
  const priorFunctions = context.priorFunctions ?? new Set();
  const statements = parseSqlStatements(sql);
  let verdict = "additive";
  const findings = [];

  for (const stmt of statements) {
    const res = classifyStatement(stmt, { createdTables, priorFunctions });
    verdict = maxVerdict(verdict, res.verdict);
    if (res.verdict !== "additive") {
      findings.push({
        line: stmt.line,
        verdict: res.verdict,
        reason: res.reason,
        snippet: summarizeSql(stmt.raw),
      });
    }
  }

  return {
    verdict,
    statementCount: statements.length,
    findings,
  };
}

export function listMigrationFiles(migrationsDir) {
  if (!fs.existsSync(migrationsDir)) {
    throw new Error(`Migrations directory not found: ${migrationsDir}`);
  }
  const entries = fs.readdirSync(migrationsDir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const match = entry.name.match(MIGRATION_FILE_RE);
    if (!match) continue;
    files.push({
      id: match[1],
      filename: entry.name,
      fullPath: path.join(migrationsDir, entry.name),
    });
  }
  files.sort((a, b) => a.id.localeCompare(b.id));
  return files;
}

export function parseArgs(argv) {
  const args = {
    from: null,
    to: null,
    migrations: null,
    json: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") {
      args.json = true;
      continue;
    }
    if (arg === "--from") {
      const val = argv[++i];
      if (!val || !MIGRATION_ID_RE.test(val)) {
        throw new Error(`Invalid --from migration id: ${val ?? "(missing)"}`);
      }
      args.from = val;
      continue;
    }
    if (arg === "--to") {
      const val = argv[++i];
      if (!val || !MIGRATION_ID_RE.test(val)) {
        throw new Error(`Invalid --to migration id: ${val ?? "(missing)"}`);
      }
      args.to = val;
      continue;
    }
    if (arg === "--migrations") {
      const val = argv[++i];
      if (!val || !MIGRATION_LIST_RE.test(val)) {
        throw new Error(`Invalid --migrations list: ${val ?? "(missing)"}`);
      }
      args.migrations = val.split(",");
      continue;
    }
    throw new Error(`Unknown or unexpected argument: ${arg}`);
  }

  if (args.migrations && (args.from !== null || args.to !== null)) {
    throw new Error("Cannot combine --migrations with --from or --to");
  }
  if (args.to !== null && args.from === null) {
    throw new Error("--to requires --from");
  }
  if (args.migrations === null && args.from === null) {
    throw new Error("Must specify either --from <id> or --migrations <id1,id2,...>");
  }
  if (args.from !== null && args.to !== null && args.from >= args.to) {
    throw new Error(`--from (${args.from}) must be less than --to (${args.to})`);
  }

  return args;
}

export function selectMigrations(allFiles, args) {
  const byId = new Map(allFiles.map((f) => [f.id, f]));

  if (args.migrations) {
    const selected = [];
    const seen = new Set();
    for (const id of args.migrations) {
      const file = byId.get(id);
      if (!file) {
        throw new Error(`Migration ${id} not found`);
      }
      if (!seen.has(id)) {
        seen.add(id);
        selected.push(file);
      }
    }
    return selected;
  }

  if (!byId.has(args.from)) {
    throw new Error(`--from migration ${args.from} not found`);
  }
  const effectiveTo = args.to ?? allFiles[allFiles.length - 1]?.id;
  if (!effectiveTo || !byId.has(effectiveTo)) {
    throw new Error(`--to migration ${args.to} not found`);
  }

  const selected = allFiles.filter((f) => f.id > args.from && f.id <= effectiveTo);
  if (selected.length === 0) {
    throw new Error(`No migrations found in range (${args.from}, ${effectiveTo}]`);
  }
  return selected;
}

function escapeMdCell(text) {
  return String(text).replace(/\|/g, "\\|").replace(/</g, "&lt;").replace(/`/g, "\\`");
}

export function formatMarkdownReport(report) {
  const lines = [
    "| Migration | Verdict | Notable Statements |",
    "|---|---|---|",
  ];
  for (const m of report.migrations) {
    const notable =
      m.findings.length === 0
        ? "-"
        : m.findings
            .map((f) => `L${f.line} [${f.verdict}] ${escapeMdCell(f.reason)}: \`${escapeMdCell(f.snippet)}\``)
            .join("<br>");
    lines.push(`| ${m.id} (${escapeMdCell(m.filename)}) | ${m.verdict} | ${notable} |`);
  }
  lines.push("");
  lines.push(`Overall verdict: **${report.verdict}** (${report.migrations.length} migration(s) checked)`);
  return lines.join("\n");
}

export function runMigrationCompat(argv, options = {}) {
  const migrationsDir = options.migrationsDir ?? DEFAULT_MIGRATIONS_DIR;
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;

  let args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    stderr.write(`Error: ${err.message}\n`);
    return 2;
  }

  let allFiles;
  let selected;
  try {
    allFiles = listMigrationFiles(migrationsDir);
    selected = selectMigrations(allFiles, args);
  } catch (err) {
    stderr.write(`Error: ${err.message}\n`);
    return 2;
  }

  // Collect function names defined in migrations prior to the earliest selected migration
  const earliestId = selected.reduce((min, f) => (f.id < min ? f.id : min), selected[0].id);
  const priorFunctions = new Set();
  for (const file of allFiles) {
    if (file.id >= earliestId) continue;
    const sql = fs.readFileSync(file.fullPath, "utf8");
    for (const stmt of parseSqlStatements(sql)) {
      const m = stmt.topLevel
        .replace(/\s+/g, " ")
        .trim()
        .match(/^CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+((?:"[^"]+"|[a-zA-Z_][a-zA-Z0-9_]*)(?:\.(?:"[^"]+"|[a-zA-Z_][a-zA-Z0-9_]*))?)\s*\(/i);
      if (m) {
        priorFunctions.add(normalizeIdentifier(m[1]));
      }
    }
  }

  let overallVerdict = "additive";
  const migrationResults = [];

  for (const file of selected) {
    const sql = fs.readFileSync(file.fullPath, "utf8");
    const result = analyzeMigrationSql(sql, {
      createdTables: new Set(),
      priorFunctions,
    });
    overallVerdict = maxVerdict(overallVerdict, result.verdict);
    migrationResults.push({
      id: file.id,
      filename: file.filename,
      verdict: result.verdict,
      statementCount: result.statementCount,
      findings: result.findings,
    });
  }

  const report = {
    verdict: overallVerdict,
    migrations: migrationResults,
  };

  if (args.json) {
    stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    stdout.write(`${formatMarkdownReport(report)}\n`);
  }

  return overallVerdict === "additive" ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const code = runMigrationCompat(process.argv.slice(2));
  process.exitCode = code;
}
