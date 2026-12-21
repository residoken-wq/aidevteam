#!/usr/bin/env node
/**
 * Read-only static inventory of SQL template-literal queries in apps/api/src and packages/* /src.
 * Does NOT connect to any database or make network calls.
 *
 * Usage:
 *   node scripts/tenant-scope/inventory.mjs [--json] [--root <dir>] [--include-tests]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(__dirname, "../..");

const TEST_FILE_RE = /\.(test|spec)\.ts$/i;

function toPosixPath(p) {
  return p.split(path.sep).join("/");
}

/**
 * Recursively collect .ts files under dir.
 */
function collectTsFiles(dir, includeTests, out = []) {
  if (!fs.existsSync(dir)) return out;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".next") continue;
      if (!includeTests && entry.name === "__tests__") continue;
      collectTsFiles(full, includeTests, out);
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      if (entry.name.endsWith(".d.ts")) continue;
      if (!includeTests && TEST_FILE_RE.test(entry.name)) continue;
      out.push(full);
    }
  }
  return out;
}

/**
 * Discover target directories: apps/api/src and packages/* /src.
 */
export function findTargetDirs(rootDir) {
  const dirs = [];
  const apiSrc = path.join(rootDir, "apps", "api", "src");
  if (fs.existsSync(apiSrc)) dirs.push(apiSrc);

  const packagesDir = path.join(rootDir, "packages");
  if (fs.existsSync(packagesDir)) {
    const pkgEntries = fs.readdirSync(packagesDir, { withFileTypes: true });
    pkgEntries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of pkgEntries) {
      if (!entry.isDirectory()) continue;
      const pkgSrc = path.join(packagesDir, entry.name, "src");
      if (fs.existsSync(pkgSrc)) dirs.push(pkgSrc);
    }
  }
  return dirs;
}

/**
 * Extract all template literals from TypeScript source with their 1-based start line.
 * Handles single/double quotes, line/block comments, escapes, and nested ${...} expressions.
 */
export function extractTemplateLiterals(source) {
  const literals = [];
  const n = source.length;
  let i = 0;
  let line = 1;

  function skipQuoted(quote) {
    i++; // skip opening quote
    while (i < n) {
      const ch = source[i];
      if (ch === "\\") {
        if (i + 1 < n && source[i + 1] === "\n") line++;
        i += 2;
        continue;
      }
      if (ch === "\n") line++;
      if (ch === quote) {
        i++;
        return;
      }
      i++;
    }
  }

  function skipLineComment() {
    i += 2;
    while (i < n && source[i] !== "\n") i++;
  }

  function skipBlockComment() {
    i += 2;
    while (i < n) {
      if (source[i] === "\n") line++;
      if (source[i] === "*" && source[i + 1] === "/") {
        i += 2;
        return;
      }
      i++;
    }
  }

  function parseTemplateLiteral() {
    const startLine = line;
    let text = "";
    i++; // skip opening `
    while (i < n) {
      const ch = source[i];
      if (ch === "\\") {
        text += ch;
        if (i + 1 < n) {
          if (source[i + 1] === "\n") line++;
          text += source[i + 1];
        }
        i += 2;
        continue;
      }
      if (ch === "`") {
        i++;
        literals.push({ line: startLine, text });
        return;
      }
      if (ch === "$" && source[i + 1] === "{") {
        text += "${...}";
        i += 2;
        let depth = 1;
        while (i < n && depth > 0) {
          const c = source[i];
          if (c === "'" || c === '"') {
            skipQuoted(c);
          } else if (c === "`") {
            parseTemplateLiteral();
          } else if (c === "/" && source[i + 1] === "/") {
            skipLineComment();
          } else if (c === "/" && source[i + 1] === "*") {
            skipBlockComment();
          } else if (c === "{") {
            depth++;
            i++;
          } else if (c === "}") {
            depth--;
            i++;
          } else {
            if (c === "\n") line++;
            i++;
          }
        }
        continue;
      }
      if (ch === "\n") line++;
      text += ch;
      i++;
    }
  }

  while (i < n) {
    const ch = source[i];
    if (ch === "'" || ch === '"') {
      skipQuoted(ch);
    } else if (ch === "/" && source[i + 1] === "/") {
      skipLineComment();
    } else if (ch === "/" && source[i + 1] === "*") {
      skipBlockComment();
    } else if (ch === "`") {
      parseTemplateLiteral();
    } else {
      if (ch === "\n") line++;
      i++;
    }
  }

  return literals;
}

function stripSqlComments(sql) {
  return sql
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ");
}

function normalizeTableName(raw) {
  if (!raw) return null;
  const cleaned = raw.replace(/"/g, "").trim();
  const parts = cleaned.split(".");
  return parts[parts.length - 1].toLowerCase();
}

/**
 * Determine if a template literal contains a SQL statement and analyze its tenant scoping.
 * Returns null if not a SQL query.
 */
export function analyzeSqlTemplate(text) {
  const cleaned = stripSqlComments(text);
  const trimmed = cleaned.trim();
  if (!trimmed) return null;

  // Match real SQL statements (avoiding false positives like HTTP `DELETE /api/...`)
  const isWithSql = /^WITH\b[\s\S]*?\b(?:SELECT|INSERT|UPDATE|DELETE)\b/i.test(trimmed);
  const isSelectSql = /\bSELECT\b[\s\S]*?\bFROM\b/i.test(trimmed) && !/\b(?:GET|POST|PUT|PATCH|DELETE)\s+\//i.test(trimmed);
  const isInsertSql = /\bINSERT\s+INTO\s+[a-zA-Z0-9_."]+/i.test(trimmed);
  const isUpdateSql = /\bUPDATE\s+[a-zA-Z0-9_."]+\s+(?:SET\b|[a-zA-Z0-9_]+\s+SET\b)/i.test(trimmed);
  const isDeleteSql = /\bDELETE\s+FROM\s+[a-zA-Z0-9_."]+/i.test(trimmed);

  if (!isWithSql && !isSelectSql && !isInsertSql && !isUpdateSql && !isDeleteSql) {
    return null;
  }

  let operation = "SELECT";
  if (/^(?:WITH\b[\s\S]*?\)\s*)?INSERT\b/i.test(trimmed)) operation = "INSERT";
  else if (/^(?:WITH\b[\s\S]*?\)\s*)?UPDATE\b/i.test(trimmed)) operation = "UPDATE";
  else if (/^(?:WITH\b[\s\S]*?\)\s*)?DELETE\b/i.test(trimmed)) operation = "DELETE";
  else if (/^WITH\b/i.test(trimmed)) operation = "WITH";

  // Extract main table
  let table = null;
  if (operation === "INSERT") {
    const m = trimmed.match(/\bINSERT\s+INTO\s+([a-zA-Z0-9_."]+)/i);
    if (m) table = normalizeTableName(m[1]);
  } else if (operation === "UPDATE") {
    const m = trimmed.match(/\bUPDATE\s+([a-zA-Z0-9_."]+)/i);
    if (m) table = normalizeTableName(m[1]);
  } else if (operation === "DELETE") {
    const m = trimmed.match(/\bDELETE\s+FROM\s+([a-zA-Z0-9_."]+)/i);
    if (m) table = normalizeTableName(m[1]);
  } else {
    // For WITH ... SELECT ... FROM <table>, try to skip CTE definitions if possible
    let body = trimmed;
    if (/^WITH\b/i.test(trimmed)) {
      // Find the last top-level SELECT ... FROM if CTEs precede it
      const afterCte = trimmed.match(/\)\s*(?:SELECT|INSERT|UPDATE|DELETE)\b[\s\S]*$/i);
      if (afterCte) body = afterCte[0];
    }
    const m = body.match(/\bFROM\s+([a-zA-Z0-9_."]+)/i);
    if (m) {
      const candidate = normalizeTableName(m[1]);
      table = candidate === "(" ? "(subquery)" : candidate;
    }
  }

  // Check JOIN ... ON ... org_id
  const joinRegex = /\bJOIN\b[\s\S]*?\bON\b([\s\S]*?)(?=\b(?:WHERE|GROUP\s+BY|ORDER\s+BY|HAVING|LIMIT|OFFSET|UNION|EXCEPT|INTERSECT|JOIN|LEFT|RIGHT|INNER|FULL|CROSS|RETURNING|SET|VALUES)\b|;|$)/gi;
  let hasOrgIdJoin = false;
  let jm;
  while ((jm = joinRegex.exec(trimmed)) !== null) {
    if (/\borg_id\b/i.test(jm[1])) {
      hasOrgIdJoin = true;
      break;
    }
  }

  // Check org_id condition in WHERE (or INSERT column list / VALUES / ON CONFLICT)
  let hasOrgIdCondition = false;
  const whereMatch = trimmed.match(/\bWHERE\b([\s\S]*)$/i);
  if (whereMatch && /\borg_id\b/i.test(whereMatch[1])) {
    hasOrgIdCondition = true;
  } else if (operation === "INSERT") {
    const colMatch = trimmed.match(/\bINSERT\s+INTO\s+[a-zA-Z0-9_."]+\s*\(([^)]+)\)/i);
    if (colMatch && /\borg_id\b/i.test(colMatch[1])) {
      hasOrgIdCondition = true;
    }
  }

  const snippet = trimmed.replace(/\s+/g, " ").slice(0, 120);

  return {
    operation,
    table: table ?? "(unknown)",
    hasOrgIdCondition,
    hasOrgIdJoin,
    snippet,
  };
}

/**
 * Scan a single TypeScript file content.
 */
export function scanFileContent(filePath, content) {
  const literals = extractTemplateLiterals(content);
  const results = [];
  for (const lit of literals) {
    const info = analyzeSqlTemplate(lit.text);
    if (!info) continue;
    results.push({
      file: filePath,
      line: lit.line,
      ...info,
    });
  }
  return results;
}

/**
 * Scan the repository and return inventory report.
 */
export function scanRepo(rootDir = DEFAULT_ROOT, options = {}) {
  const includeTests = Boolean(options.includeTests);
  const targetDirs = findTargetDirs(rootDir);
  const files = [];
  for (const dir of targetDirs) {
    collectTsFiles(dir, includeTests, files);
  }

  const queries = [];
  for (const absFile of files) {
    const rel = toPosixPath(path.relative(rootDir, absFile));
    const content = fs.readFileSync(absFile, "utf8");
    queries.push(...scanFileContent(rel, content));
  }

  const withoutOrgIdCondition = queries.filter((q) => !q.hasOrgIdCondition).length;
  const withoutOrgIdAny = queries.filter((q) => !q.hasOrgIdCondition && !q.hasOrgIdJoin).length;

  return {
    root: toPosixPath(rootDir),
    scannedFiles: files.length,
    totalQueries: queries.length,
    withoutOrgIdCondition,
    withoutOrgIdAny,
    queries,
  };
}

function parseArgs(argv) {
  let json = false;
  let includeTests = false;
  let root = DEFAULT_ROOT;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") json = true;
    else if (arg === "--include-tests") includeTests = true;
    else if (arg === "--root" && i + 1 < argv.length) {
      root = path.resolve(argv[++i]);
    } else if (arg === "--help" || arg === "-h") {
      process.stdout.write(
        "Usage: node scripts/tenant-scope/inventory.mjs [--json] [--root <dir>] [--include-tests]\n",
      );
      process.exit(0);
    } else {
      process.stderr.write(`Unknown argument: ${arg}\n`);
      process.exit(2);
    }
  }
  return { json, includeTests, root };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const report = scanRepo(args.root, { includeTests: args.includeTests });

  if (args.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(
      `Tenant Scope SQL Inventory: ${report.scannedFiles} files scanned, ${report.totalQueries} SQL queries found\n`,
    );
    process.stdout.write(
      `Without org_id condition: ${report.withoutOrgIdCondition} | Without org_id condition or JOIN: ${report.withoutOrgIdAny}\n\n`,
    );
    for (const q of report.queries) {
      process.stdout.write(
        `${q.file}:${q.line} | ${q.operation} | table=${q.table} | org_id_cond=${q.hasOrgIdCondition} | org_id_join=${q.hasOrgIdJoin}\n`,
      );
    }
  }
}
