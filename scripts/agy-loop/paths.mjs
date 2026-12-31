// Excluded paths from docs/governance/SELF_MERGE_POLICY.md section 2 ("Danh sách loại trừ: luôn chờ Owner").
// Any brief whose Files: glob allows (overlaps) any of these paths must be refused.
export const EXCLUDED_PATH_PATTERNS = Object.freeze([
  // Quy tắc, governance
  "CLAUDE.md",
  "docs/governance/**",
  "policies/**",
  "docs/operations/RELEASE_POLICY.md",
  "docs/operations/proposals/**",
  // Release, production
  "docs/releases/**",
  "deploy/**",
  // CI, bảo mật repo (SELF_MERGE_POLICY.md §2 lists `scripts/**` running in CI)
  ".github/**",
  ".gitleaksignore",
  ".gitignore",
  "scripts/**",
  // DB
  "packages/db/migrations/**",
  "packages/db/src/schema.ts",
  "packages/db/src/admin.ts",
  "packages/db/src/seed*",
  "packages/db/src/seed/**",
  // Xác thực, phân quyền
  "apps/api/src/auth/**",
  "apps/api/src/rbac/**",
  "packages/contracts/src/rbac.ts",
  // Approval
  "apps/api/src/approvals/**",
  "packages/contracts/src/approval.ts",
  // Tích hợp ngoài, ghi ra ngoài
  "apps/api/src/github/**",
  "apps/api/src/manager/**",
  "apps/api/src/providers/**",
  "packages/worker-runtime/**",
  // Cấu hình, secret
  "apps/api/src/config.ts",
  "apps/api/src/worker-config.ts",
  ".env.example",
  ".env*",
  // Máy trạng thái
  "packages/contracts/src/task.ts",
  "docs/architecture/STATE_MACHINES.md",
  // Bổ sung bảo vệ manifest/lockfile/agent/Docker
  "package.json",
  "**/package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  ".npmrc",
  "**/.npmrc",
  ".agent/**",
  ".agents/**",
  "**/CLAUDE.md",
  "**/Dockerfile*",
]);

/**
 * Validates and normalizes a repo-relative POSIX path. Rejects traversal, backslashes, drive letters, and NUL bytes.
 */
export function normalizeAndValidateRepoPath(rawPath) {
  if (typeof rawPath !== "string" || rawPath.length === 0) {
    throw new Error("Invalid repo path: empty");
  }
  if (rawPath.includes("\0")) {
    throw new Error("Invalid repo path: NUL byte");
  }
  if (rawPath.includes("\\")) {
    throw new Error(`Invalid repo path (backslash forbidden): ${rawPath}`);
  }
  if (rawPath.startsWith("/") || /^[a-zA-Z]:/.test(rawPath)) {
    throw new Error(`Invalid repo path (absolute path forbidden): ${rawPath}`);
  }
  if (rawPath.endsWith("/") || rawPath.includes("//")) {
    throw new Error(`Invalid repo path (empty segment): ${rawPath}`);
  }
  const segments = rawPath.split("/");
  for (const seg of segments) {
    if (seg === "" || seg === "." || seg === "..") {
      throw new Error(`Invalid repo path segment '${seg}': ${rawPath}`);
    }
  }
  return rawPath;
}

export function validateGlobPattern(rawGlob) {
  const cleaned = normalizeAndValidateRepoPath(rawGlob);
  if (/[{}[\]]/.test(cleaned)) {
    throw new Error(`Unsupported glob syntax in Files pattern: ${cleaned}`);
  }
  const segments = cleaned.split("/");
  for (const seg of segments) {
    if (seg.includes("**") && seg !== "**") {
      throw new Error(`'**' must occupy an entire path segment: ${cleaned}`);
    }
  }
  return cleaned;
}

function matchSegment(patternSeg, textSeg, caseInsensitive = false) {
  const pStr = caseInsensitive ? patternSeg.toLowerCase() : patternSeg;
  const tStr = caseInsensitive ? textSeg.toLowerCase() : textSeg;
  const memo = new Map();
  function dp(i, j) {
    const key = `${i}:${j}`;
    if (memo.has(key)) return memo.get(key);
    let res = false;
    if (i === pStr.length && j === tStr.length) {
      res = true;
    } else if (i < pStr.length && pStr[i] === "*") {
      res = dp(i + 1, j) || (j < tStr.length && dp(i, j + 1));
    } else if (i < pStr.length && j < tStr.length) {
      if (pStr[i] === "?" || pStr[i] === tStr[j]) {
        res = dp(i + 1, j + 1);
      }
    }
    memo.set(key, res);
    return res;
  }
  return dp(0, 0);
}

function segmentsOverlap(segA, segB, caseInsensitive = false) {
  const aStr = caseInsensitive ? segA.toLowerCase() : segA;
  const bStr = caseInsensitive ? segB.toLowerCase() : segB;
  const memo = new Map();
  function dp(i, j) {
    const key = `${i}:${j}`;
    if (memo.has(key)) return memo.get(key);
    let res = false;
    if (i === aStr.length && j === bStr.length) {
      res = true;
    } else if (i < aStr.length && aStr[i] === "*") {
      res = dp(i + 1, j) || (j < bStr.length && dp(i, j + 1));
    } else if (j < bStr.length && bStr[j] === "*") {
      res = dp(i, j + 1) || (i < aStr.length && dp(i + 1, j));
    } else if (i < aStr.length && j < bStr.length) {
      const a = aStr[i];
      const b = bStr[j];
      if (a === b || a === "?" || b === "?") {
        res = dp(i + 1, j + 1);
      }
    }
    memo.set(key, res);
    return res;
  }
  return dp(0, 0);
}

export function matchesGlob(filePath, globPattern, { caseInsensitive = false } = {}) {
  const validPath = normalizeAndValidateRepoPath(filePath);
  const validGlob = validateGlobPattern(globPattern);
  const pathSegs = validPath.split("/");
  const globSegs = validGlob.split("/");

  const memo = new Map();
  function dp(gi, pi) {
    const key = `${gi}:${pi}`;
    if (memo.has(key)) return memo.get(key);
    let res = false;
    if (gi === globSegs.length && pi === pathSegs.length) {
      res = true;
    } else if (gi < globSegs.length && globSegs[gi] === "**") {
      res = dp(gi + 1, pi) || (pi < pathSegs.length && dp(gi, pi + 1));
    } else if (gi < globSegs.length && pi < pathSegs.length) {
      res = matchSegment(globSegs[gi], pathSegs[pi], caseInsensitive) && dp(gi + 1, pi + 1);
    }
    memo.set(key, res);
    return res;
  }
  return dp(0, 0);
}

export function globsOverlap(globA, globB, { caseInsensitive = false } = {}) {
  const segA = validateGlobPattern(globA).split("/");
  const segB = validateGlobPattern(globB).split("/");

  const memo = new Map();
  function dp(i, j) {
    const key = `${i}:${j}`;
    if (memo.has(key)) return memo.get(key);
    let res = false;
    if (i === segA.length && j === segB.length) {
      res = true;
    } else if (i < segA.length && segA[i] === "**") {
      res = dp(i + 1, j) || (j < segB.length && dp(i, j + 1));
    } else if (j < segB.length && segB[j] === "**") {
      res = dp(i, j + 1) || (i < segA.length && dp(i + 1, j));
    } else if (i < segA.length && j < segB.length) {
      res = segmentsOverlap(segA[i], segB[j], caseInsensitive) && dp(i + 1, j + 1);
    }
    memo.set(key, res);
    return res;
  }
  return dp(0, 0);
}

export function isPathExcluded(filePath) {
  const valid = normalizeAndValidateRepoPath(filePath);
  return EXCLUDED_PATH_PATTERNS.some((pattern) =>
    matchesGlob(valid, pattern, { caseInsensitive: true }),
  );
}

export function isPathAllowedByFiles(filePath, allowedFiles) {
  const valid = normalizeAndValidateRepoPath(filePath);
  return allowedFiles.some((pattern) => matchesGlob(valid, pattern));
}

function isGenericDirOrExtWildcard(globPattern) {
  const lastSeg = globPattern.split("/").pop() ?? "";
  return lastSeg === "**" || lastSeg === "*" || /^\*\.[A-Za-z0-9_-]+$/.test(lastSeg);
}

/**
 * Validates all Files: patterns in a brief and refuses any that overlap EXCLUDED_PATH_PATTERNS.
 */
export function validateBriefFiles(files) {
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error("Brief Files: list must be non-empty");
  }
  const normalized = [];
  for (const raw of files) {
    const glob = validateGlobPattern(raw);
    for (const excluded of EXCLUDED_PATH_PATTERNS) {
      // Recursive basename exclusions (e.g. **/package.json, **/Dockerfile*) block briefs that target
      // those filenames while still letting directory scopes like apps/web/** pass (enforced at pre-push).
      if (excluded.startsWith("**/") && isGenericDirOrExtWildcard(glob)) {
        continue;
      }
      if (globsOverlap(glob, excluded, { caseInsensitive: true })) {
        throw new Error(`Brief Files pattern '${glob}' allows excluded path '${excluded}'`);
      }
    }
    normalized.push(glob);
  }
  return normalized;
}
