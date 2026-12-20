#!/usr/bin/env node
/**
 * Generate a draft `PRODUCTION_RUNBOOK.md` from current and previous release manifests.
 *
 * Usage:
 *   pnpm release:runbook --manifest <docs/releases/X/manifest.json> --prev-manifest <docs/releases/Y/manifest.json> \
 *     --manifest-pr <N> --window "HH:MM DD/MM/YYYY" --expected-flags FLAG1,FLAG2,... --out <file> \
 *     [--current-migration NNNN] [--force]
 *
 * Security invariants:
 * - Strictly offline & local read-only (never calls network, `gh`, HTTP, or AI/LLM).
 * - Only reads `--manifest`, `--prev-manifest`, and `deploy/release.sh` (or `--release-sh`).
 * - Refuses to overwrite an existing `--out` file unless `--force` is specified.
 * - Validates both manifests via `@aidevteam/contracts` (`parseReleaseManifest`, `computeReleaseManifestDigest`); invalid -> exit 2.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validatePositiveInt } from "./lib/gh.mjs";
import { loadReleaseManifestContracts } from "./release-dossier.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_REPO_ROOT = path.resolve(__dirname, "..");

const WINDOW_RE = /^(\d{2}):(\d{2}) (\d{2})\/(\d{2})\/(\d{4})$/;
const FLAG_NAME_RE = /^[A-Z][A-Z0-9_]*$/;
const MIGRATION_NUM_RE = /^\d{4}$/;

const BASE_KNOWN_FLAGS = [
  "GITHUB_ISSUES_ENABLED",
  "CLAUDE_PR_REVIEW_ENABLED",
  "GITHUB_CHECKS_PUBLISH_ENABLED",
  "GITHUB_RECONCILE_ENABLED",
  "CLAUDE_MANAGER_ENABLED",
  "MOCK_WORKER_ENABLED",
  "GITHUB_WEBHOOK_ENABLED",
  "GITHUB_SYNC_ENABLED",
  "RELEASE_APPROVAL_VERIFY_ENABLED",
  "SUPPORT_GATEWAY_ENABLED",
  "SUPPORT_RETENTION_ENABLED",
  "WORKER_API_ENABLED",
  "WORKER_API_CODING_ENABLED",
  "WORKER_API_PUBLISH_ENABLED",
  "CODING_RUNNER_ENABLED",
  "CODING_RUNNER_REPO_SYNC_ENABLED",
  "CODING_RUNNER_PUBLISH_ENABLED",
  "NOTIFICATION_EMAIL_ENABLED",
  "NOTIFICATION_RULES_ENABLED",
];

class ArgumentError extends Error {}
class OverwriteError extends Error {}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function shortVersion(semver) {
  return semver.endsWith(".0") ? semver.slice(0, -2) : semver;
}

export function computeEarliestWindow(windowStr) {
  if (typeof windowStr !== "string") {
    throw new ArgumentError('--window "HH:MM DD/MM/YYYY" is required');
  }
  const match = windowStr.trim().match(WINDOW_RE);
  if (!match) {
    throw new ArgumentError(`Invalid --window format (expected "HH:MM DD/MM/YYYY"): ${windowStr}`);
  }
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  const dd = Number(match[3]);
  const mo = Number(match[4]);
  const yyyy = Number(match[5]);

  if (hh < 0 || hh > 23 || mm < 0 || mm > 59 || dd < 1 || dd > 31 || mo < 1 || mo > 12) {
    throw new ArgumentError(`Invalid date/time in --window: ${windowStr}`);
  }
  const baseMs = Date.UTC(yyyy, mo - 1, dd, hh, mm);
  const check = new Date(baseMs);
  if (
    check.getUTCFullYear() !== yyyy ||
    check.getUTCMonth() !== mo - 1 ||
    check.getUTCDate() !== dd
  ) {
    throw new ArgumentError(`Invalid calendar date in --window: ${windowStr}`);
  }

  const earliest = new Date(baseMs - 15 * 60 * 1000);
  const earliestTime = `${pad2(earliest.getUTCHours())}:${pad2(earliest.getUTCMinutes())}`;
  const earliestDate = `${pad2(earliest.getUTCDate())}/${pad2(earliest.getUTCMonth() + 1)}/${earliest.getUTCFullYear()}`;

  return {
    time: `${pad2(hh)}:${pad2(mm)}`,
    date: `${pad2(dd)}/${pad2(mo)}/${yyyy}`,
    earliestTime,
    earliestDate,
  };
}

function parseExpectedFlags(raw) {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new ArgumentError("--expected-flags FLAG1,FLAG2,... is required");
  }
  const flags = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (flags.length === 0) {
    throw new ArgumentError("--expected-flags must contain at least one flag name");
  }
  for (const flag of flags) {
    if (!FLAG_NAME_RE.test(flag)) {
      throw new ArgumentError(`Invalid flag name in --expected-flags: ${flag}`);
    }
  }
  return [...new Set(flags)];
}

export function parseRunbookCliArgs(argv, { repoRoot = DEFAULT_REPO_ROOT, cwd = process.cwd() } = {}) {
  const args = argv[0] === "--" ? argv.slice(1) : argv;
  let manifestPath = null;
  let prevManifestPath = null;
  let manifestPr = null;
  let windowStr = null;
  let expectedFlagsRaw = null;
  let outPath = null;
  let currentMigration = null;
  let releaseShPath = null;
  let force = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--force") {
      force = true;
    } else if (arg === "--manifest") {
      if (i + 1 >= args.length || manifestPath !== null) {
        throw new ArgumentError("Missing or duplicate --manifest argument");
      }
      manifestPath = args[++i];
    } else if (arg === "--prev-manifest") {
      if (i + 1 >= args.length || prevManifestPath !== null) {
        throw new ArgumentError("Missing or duplicate --prev-manifest argument");
      }
      prevManifestPath = args[++i];
    } else if (arg === "--manifest-pr") {
      if (i + 1 >= args.length || manifestPr !== null) {
        throw new ArgumentError("Missing or duplicate --manifest-pr argument");
      }
      try {
        manifestPr = validatePositiveInt(args[++i], "--manifest-pr");
      } catch (err) {
        throw new ArgumentError(err.message);
      }
    } else if (arg === "--window") {
      if (i + 1 >= args.length || windowStr !== null) {
        throw new ArgumentError("Missing or duplicate --window argument");
      }
      windowStr = args[++i];
    } else if (arg === "--expected-flags") {
      if (i + 1 >= args.length || expectedFlagsRaw !== null) {
        throw new ArgumentError("Missing or duplicate --expected-flags argument");
      }
      expectedFlagsRaw = args[++i];
    } else if (arg === "--out") {
      if (i + 1 >= args.length || outPath !== null) {
        throw new ArgumentError("Missing or duplicate --out argument");
      }
      outPath = args[++i];
    } else if (arg === "--current-migration") {
      if (i + 1 >= args.length || currentMigration !== null) {
        throw new ArgumentError("Missing or duplicate --current-migration argument");
      }
      currentMigration = args[++i];
      if (!MIGRATION_NUM_RE.test(currentMigration)) {
        throw new ArgumentError(`Invalid --current-migration (expected 4 digits NNNN): ${currentMigration}`);
      }
    } else if (arg === "--release-sh") {
      if (i + 1 >= args.length || releaseShPath !== null) {
        throw new ArgumentError("Missing or duplicate --release-sh argument");
      }
      releaseShPath = args[++i];
    } else {
      throw new ArgumentError(`Unknown or unexpected argument: ${arg}`);
    }
  }

  if (!manifestPath) throw new ArgumentError("--manifest <file> is required");
  if (!prevManifestPath) throw new ArgumentError("--prev-manifest <file> is required");
  if (manifestPr === null) throw new ArgumentError("--manifest-pr <N> is required");
  if (!windowStr) throw new ArgumentError('--window "HH:MM DD/MM/YYYY" is required');
  if (!expectedFlagsRaw) throw new ArgumentError("--expected-flags FLAG1,FLAG2,... is required");
  if (!outPath || outPath.trim().length === 0) throw new ArgumentError("--out <file> is required");

  const windowInfo = computeEarliestWindow(windowStr);
  const expectedFlags = parseExpectedFlags(expectedFlagsRaw);

  return {
    manifestPath: path.resolve(cwd, manifestPath),
    prevManifestPath: path.resolve(cwd, prevManifestPath),
    manifestPr,
    windowInfo,
    expectedFlags,
    outPath: path.resolve(cwd, outPath),
    currentMigration,
    releaseShPath: releaseShPath
      ? path.resolve(cwd, releaseShPath)
      : path.join(repoRoot, "deploy/release.sh"),
    force,
  };
}

function loadAndValidateManifest(filePath, label, parseReleaseManifest) {
  if (!fs.existsSync(filePath)) {
    throw new ArgumentError(`${label} file does not exist: ${filePath}`);
  }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (err) {
    throw new ArgumentError(`${label} is not valid JSON (${filePath}): ${err.message}`);
  }
  const parsed = parseReleaseManifest(raw);
  if (!parsed.ok) {
    throw new ArgumentError(`${label} failed schema validation (${parsed.issues.join(", ")})`);
  }
  const apiImage = parsed.manifest.images.find((img) => img.name === "api")?.ref;
  const webImage = parsed.manifest.images.find((img) => img.name === "web")?.ref;
  if (!apiImage || !webImage) {
    throw new ArgumentError(`${label} must contain both 'api' and 'web' images`);
  }
  return { manifest: parsed.manifest, apiImage, webImage };
}

function releaseShSupportsManifest(releaseShPath) {
  if (!fs.existsSync(releaseShPath)) return false;
  const content = fs.readFileSync(releaseShPath, "utf8");
  return content.includes("--manifest)");
}

export function renderRunbookMarkdown({
  manifest,
  apiImage,
  webImage,
  manifestDigest,
  prevManifest,
  prevApiImage,
  prevWebImage,
  manifestPr,
  windowInfo,
  expectedFlags,
  currentMigration,
  supportsManifestFlag,
}) {
  const ver = shortVersion(manifest.release_version);
  const prevVer = shortVersion(prevManifest.release_version);
  const shortSha = manifest.target_sha.slice(0, 7);
  const prevShortSha = prevManifest.target_sha.slice(0, 7);
  const hasMigrations = manifest.migrations.length > 0;

  let a6Migration;
  let latestMigration = null;
  let latestMigNum = null;
  if (hasMigrations) {
    const firstMigNum = Number(manifest.migrations[0].slice(0, 4));
    a6Migration = currentMigration ?? String(firstMigNum - 1).padStart(4, "0");
    latestMigration = manifest.migrations[manifest.migrations.length - 1];
    latestMigNum = latestMigration.slice(0, 4);
  } else {
    a6Migration = currentMigration;
  }

  const allCheckFlags = [...new Set([...BASE_KNOWN_FLAGS, ...expectedFlags])];
  const flagsRegex = allCheckFlags.join("|");
  const expectedFlagsBullets = expectedFlags.map((f) => `  - \`${f}=true\``).join("\n");

  const manifestFlagSuffix = supportsManifestFlag
    ? ` --manifest /tmp/aidevteam-src/docs/releases/${ver}/manifest.json`
    : "";

  const earliestNote =
    windowInfo.earliestDate === windowInfo.date
      ? `**${windowInfo.earliestTime}**`
      : `**${windowInfo.earliestTime} ngày ${windowInfo.earliestDate}**`;

  const d5Section = hasMigrations
    ? `
- [ ] **D5. Migration sau deploy ở \`${latestMigNum}\` (\`${latestMigration}\`).**
  \`\`\`bash
  psql -h 192.168.250.40 -U aidevteam -d aidevteam -tAc "SELECT version, name FROM schema_migrations ORDER BY version DESC LIMIT 1;"
  \`\`\`
  **Mong đợi:** \`${latestMigNum}\` (\`${latestMigration}\`). Khác thì dừng, báo Claude.
`
    : "";

  const rollbackDbNotes = hasMigrations
    ? `- **Không** \`migrate down\` trên production; rollback image cũ phải tương thích với schema mới (\`CẦN CLAUDE ĐIỀN\`: đánh giá tương thích ngược của schema mới với image \`${prevVer}\`).`
    : `- Không có migration, nên **không** có gì cần đảo ở DB. **Không** chạy \`migrate down\`.`;

  const dMax = hasMigrations ? "D5" : "D4";

  return `# Release ${ver}: Production runbook (train đề xuất ${windowInfo.date}, khung ${windowInfo.time})

> Người thao tác: Owner/người vận hành, trên VPS \`192.168.250.40\`. Claude **không** deploy và không thao tác trên production (\`CLAUDE.md\` §0, §2-1).
> SHA, image và digest lấy từ \`RELEASE_MANIFEST.md\` và \`manifest.json\` cùng thư mục. Không dán secret, token, mật khẩu hay \`DATABASE_URL\` vào chat, issue hay file này.
> Sinh tự động từ manifest (policy \`${manifest.policy_version}\`). **Mỗi khối mã chỉ chứa một lệnh.**
> **Khung đề xuất: ${windowInfo.time} ngày ${windowInfo.date}**, deploy không sớm hơn ${earliestNote}. Owner chốt khung ở A0.
>
> Khác Release ${prevVer}:
> - \`CẦN CLAUDE ĐIỀN\`: tóm tắt khác biệt so với Release ${prevVer} (PR nổi bật, migration, thay đổi script deploy/cờ).

## A. Chuẩn bị (trước giờ deploy, chưa cần approval)

- [ ] **A0. Xác nhận lô.** Owner chốt khung (mặc định ${windowInfo.time} ngày ${windowInfo.date}). Trong ngày đó chưa có lô nào deploy ở khung đã chọn, và chưa quá 2 lô/ngày. Có rồi thì dừng, báo Claude.

- [ ] **A1. Lấy mã nguồn.** PR manifest này phải được **merge trước A1**, vì A8 cần \`docs/releases/${ver}/manifest.json\` trên \`main\`. Merge PR chỉ thêm tài liệu, không đổi digest.

  Xoá bản clone cũ:
  \`\`\`bash
  rm -rf /tmp/aidevteam-src
  \`\`\`
  Clone nhánh \`main\`:
  \`\`\`bash
  git clone --depth 1 --branch main https://github.com/residoken-wq/aidevteam.git /tmp/aidevteam-src
  \`\`\`
  Kiểm tra commit:
  \`\`\`bash
  git -C /tmp/aidevteam-src log --oneline -1
  \`\`\`
  Commit in ra phải là merge commit của PR manifest ${ver} (#${manifestPr}), tức \`${shortSha}\` + chỉ thêm tài liệu \`docs/releases/${ver}/\`. Claude giữ không merge code vào \`main\` cho tới khi xong deploy. Nếu khác, dừng và báo Claude.

- [ ] **A2. Lưu bản cũ, cài \`release.sh\` mới, đối chiếu checksum.**

  Lưu \`release.sh\` ${prevVer}. Dùng \`-n\` để **không** ghi đè bản lưu nếu đã sao lưu trước đó:
  \`\`\`bash
  sudo cp -an /opt/aidevteam/release.sh /opt/aidevteam/release.sh.${prevVer}
  \`\`\`
  Cài \`release.sh\`:
  \`\`\`bash
  sudo install -o root -g root -m 755 /tmp/aidevteam-src/deploy/release.sh /opt/aidevteam/release.sh
  \`\`\`
  Đối chiếu checksum (gồm các script không đổi, để xác nhận):
  \`\`\`bash
  sha256sum /opt/aidevteam/release.sh /tmp/aidevteam-src/deploy/release.sh /opt/aidevteam/collect-evidence.sh /tmp/aidevteam-src/deploy/collect-evidence.sh /opt/aidevteam/compose.yaml /tmp/aidevteam-src/deploy/compose.yaml /opt/aidevteam/deploy.sh /tmp/aidevteam-src/deploy/deploy.sh
  \`\`\`
  **Mong đợi:** từng cặp checksum **trùng khớp**. Cặp nào khác nhau thì dừng, báo Claude tên file.

- [ ] **A3. Tạo file release-env \`/etc/aidevteam/release-${ver}.env\`.** Chép từ file ${prevVer}, đổi 2 dòng image, **không** thêm khoá gate (chạy \`--manual-approval\`).

  Chép file:
  \`\`\`bash
  sudo cp -a /etc/aidevteam/release-${prevVer}.env /etc/aidevteam/release-${ver}.env
  \`\`\`
  Đổi image:
  \`\`\`bash
  sudo sed -i -e 's#^API_IMAGE=.*#API_IMAGE=${apiImage}#' -e 's#^WEB_IMAGE=.*#WEB_IMAGE=${webImage}#' /etc/aidevteam/release-${ver}.env
  \`\`\`
  Kiểm tra dòng image (file không chứa secret):
  \`\`\`bash
  sudo grep -E '^(API|WEB)_IMAGE=' /etc/aidevteam/release-${ver}.env
  \`\`\`
  Kiểm tra quyền:
  \`\`\`bash
  sudo stat -c '%U:%G %a' /etc/aidevteam/release-${ver}.env
  \`\`\`
  **Mong đợi:** 2 dòng image đúng digest trên; quyền \`root:root 600\`.

- [ ] **A4. Pull image trước.** Không đổi trạng thái đang chạy.

  Pull image api:
  \`\`\`bash
  sudo docker pull ${apiImage}
  \`\`\`
  Pull image web:
  \`\`\`bash
  sudo docker pull ${webImage}
  \`\`\`

- [ ] **A5. Kiểm tra cờ trong \`app.env\`.** Lệnh chỉ in **tên** biến đang bật, không in giá trị:
  \`\`\`bash
  sudo grep -oE '^(${flagsRegex})=true' /etc/aidevteam/app.env || echo "none set"
  \`\`\`
  **Mong đợi:** đúng ${expectedFlags.length} dòng:
${expectedFlagsBullets}

  Có thêm dòng khác, hoặc thiếu dòng nào, thì dừng và báo Claude **tên** biến.

- [ ] **A6. Migration đang ở \`${a6Migration}\`.** Chạy bằng user vận hành, dùng \`.pgpass\` như khi backup:
  \`\`\`bash
  psql -h 192.168.250.40 -U aidevteam -d aidevteam -tAc "SELECT version, name FROM schema_migrations ORDER BY version DESC LIMIT 1;"
  \`\`\`
  **Mong đợi:** \`${a6Migration}\`. Khác thì dừng, báo Claude.

- [ ] **A7. Dry-run \`release.sh\`.** URL approval giả nhưng đúng định dạng, đặt trong ngoặc kép. PR manifest là #${manifestPr}:
  \`\`\`bash
  sudo /opt/aidevteam/release.sh --release-env /etc/aidevteam/release-${ver}.env --approval-ref "https://github.com/residoken-wq/aidevteam/pull/${manifestPr}#issuecomment-1" --manual-approval --dry-run${manifestFlagSuffix}
  \`\`\`
  - Ở dry-run, bước 3 chỉ in lệnh kiểm cờ (\`DRY-RUN: docker run … node -e …\`), **không** hỏi \`yes\`. Cờ được kiểm thật ở C1.
  - **Mong đợi:**
    - đủ \`==> [1/8]\` … \`[8/8]\`, có dòng \`MANUAL APPROVAL MODE: gate not run (policy phase 1)\`;
    - \`DRY-RUN: skip backup.sh\`, \`DRY-RUN: skip migrate status/up\`;
    - exit 0, không có \`ERROR\`/\`die\`.

  Lỗi ở bước 1 (\`release-env must be owned by root\`, \`invalid line\`, \`unknown key\`, \`gate keys missing\`, \`partial gate configuration\`) thì sửa A3 rồi chạy lại.

- [ ] **A8. Đăng ký \`manifest.json\` vào \`release_manifests\` (project \`conix/aidevteam\`) TRƯỚC khi Owner comment.** Dùng image api **${prevVer}** đang chạy. \`228839459\` là GitHub user ID của Owner (có trong allowlist):
  \`\`\`bash
  sudo docker run --rm --network host --env-file /etc/aidevteam/app.env -v /tmp/aidevteam-src/docs/releases/${ver}/manifest.json:/tmp/manifest.json:ro ${prevApiImage} node node_modules/@aidevteam/db/dist/admin-cli.js release manifest create conix aidevteam /tmp/manifest.json 228839459
  \`\`\`
  **Mong đợi:** in \`digest=${manifestDigest} target_sha=${manifest.target_sha} created\`. Digest khác thì dừng, báo Claude.

- [ ] **A9. Không còn lượt chạy \`remote_coding\` đang chờ hoặc đang chạy** (chỉ đọc). Deploy khởi động lại \`api\`; lượt chạy đang dở có thể bị ngắt.
  \`\`\`bash
  psql -h 192.168.250.40 -U aidevteam -d aidevteam -tAc "SELECT count(*) FROM agent_runs r JOIN workers w ON w.id = r.worker_id WHERE w.type = 'remote_coding' AND r.status IN ('QUEUED', 'RUNNING');"
  \`\`\`
  **Mong đợi:** \`0\`. Khác \`0\` thì chờ lượt chạy xong, hoặc huỷ trên giao diện (trang Lượt chạy), rồi chạy lại lệnh. Không sửa DB bằng tay. Không dispatch task mới tới worker \`remote_coding\` từ giờ tới khi xong E2.

## B. Owner duyệt (trong vòng 120 phút trước C1)

- [ ] **B0.** Owner đọc \`RELEASE_MANIFEST.md\` §2 (phạm vi ${manifest.pull_requests.length} PR, cờ đang bật) và §6.1 (thay đổi rủi ro cao). Không đồng ý mục nào thì **không** làm B1; báo Claude.
- [ ] **B1.** Owner comment trên PR manifest Release ${ver}, **đúng một dòng**, **không sửa sau khi gửi**:
  \`\`\`text
  /approve-production ${manifestDigest}
  \`\`\`
  Approval có hiệu lực **120 phút** từ lúc comment. Comment bị sửa thì không hợp lệ; khi đó comment lại một dòng mới.
- [ ] **B2.** Claude đối chiếu qua GitHub API: tác giả ID \`228839459\`, digest khớp, comment chưa sửa, còn trong TTL. Người vận hành lấy link comment (nút \`…\` → "Copy link", dạng \`…/pull/${manifestPr}#issuecomment-<ID>\`).

## C. Release (một lệnh, không sớm hơn 15 phút trước khung đã chốt ở A0)

- [ ] **C1.** Chạy lệnh A7, **bỏ** \`--dry-run\`, thay URL giả bằng link comment B2, thêm \`--skip-public-smoke\`:
  \`\`\`bash
  sudo /opt/aidevteam/release.sh --release-env /etc/aidevteam/release-${ver}.env --approval-ref "<link comment /approve-production>" --manual-approval --skip-public-smoke${manifestFlagSuffix}
  \`\`\`
  - Bước 3 in \`Enabled feature flags: …\` (phải đúng các cờ ở A5) rồi hỏi \`Confirm release with enabled feature flags? Type 'yes' to continue:\`. Gõ \`yes\`. Chạy lệnh trong terminal thật (không pipe), vì script cần TTY để hỏi. Danh sách cờ khác A5 thì gõ bất kỳ chữ nào khác \`yes\` để huỷ, rồi báo Claude.
  - Bỏ smoke domain công khai vì trên VPS gọi domain của chính nó bị timeout. Domain được kiểm ở E1.
  - **Mong đợi:** exit 0. Khối tóm tắt cuối có:
    - backup (\`file=… sha256=…\`);
    - \`result=OK\`, smoke PASS;
    - \`Evidence saved: …\`.
  - **In lại khối tóm tắt** (nếu terminal cắt phần đầu output C1; thay \`<evidence_dir>\` bằng đúng đường dẫn trên dòng \`Evidence saved:\` ở cuối C1, dạng \`/opt/aidevteam/evidence/<YYYYMMDDTHHMMSSZ>\`; quyền file \`600\` nên cần \`sudo\`):
    \`\`\`bash
    sudo cat <evidence_dir>/summary.txt
    \`\`\`

Lỗi ở bất kỳ bước nào: giữ nguyên trạng thái, rồi gom bằng chứng (chỉ đọc, không đọc \`app.env\`/\`.pgpass\`):
\`\`\`bash
sudo /opt/aidevteam/collect-evidence.sh
\`\`\`

| Dừng ở bước | Trạng thái | Việc cần làm |
|---|---|---|
| 1–5 | Chưa đổi gì trên production | Gửi Claude dòng lỗi |
| 6 (\`HEALTH_FAILED\`) | \`deploy.sh\` đã tự quay về ${prevVer} | Gửi Claude dòng cuối \`/opt/aidevteam/deploy.log\` và log \`worker\` (\`collect-evidence.sh\` đã gom) |
| 7 (smoke fail) | Bản ${ver} đang chạy, script **không** tự rollback | Xem mục G rồi Owner quyết định |

## D. Kiểm tra sau deploy (trên VPS)

- [ ] **D1. Container, image đang chạy, policy, \`notifier\`, \`worker\`.**

  Trạng thái các service:
  \`\`\`bash
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml ps
  \`\`\`
  Kiểm tra image đang chạy trong \`/opt/aidevteam/release.env\`:
  \`\`\`bash
  sudo grep -E '^IMAGE_(API|WEB)=' /opt/aidevteam/release.env
  \`\`\`
  Log policy của \`api\`:
  \`\`\`bash
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml logs --tail=200 api 2>&1 | grep -E 'policy_' | tail -3
  \`\`\`
  Log \`worker\`:
  \`\`\`bash
  sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml logs --tail=50 worker 2>&1 | grep -E 'worker started|worker failed|invalid worker configuration|error' | tail -5
  \`\`\`
  **Mong đợi:**
  - 4 service \`api\`, \`web\`, \`notifier\`, \`worker\` đều \`running\` (không \`restarting\`);
  - \`IMAGE_API=${apiImage}\` và \`IMAGE_WEB=${webImage}\`;
  - \`policy_loaded version=${manifest.policy_version}\`;
  - có \`worker started: …\`, **không** có \`worker failed to start\` hay \`invalid worker configuration\`.
  - Khác mong đợi thì gửi Claude 20 dòng log cuối của service đó (log đã lọc, không chứa giá trị secret).

- [ ] **D2. Header bảo mật của \`api\`.**
  \`\`\`bash
  curl -sS -o /dev/null -D - http://127.0.0.1:3001/health/ready | grep -iE '^(HTTP/|x-content-type-options|x-frame-options|content-security-policy|referrer-policy|cross-origin-resource-policy)'
  \`\`\`
  **Mong đợi:** \`200\` và đủ 5 header.

- [ ] **D3. Gateway tắt, Worker API bật.**

  Gateway:
  \`\`\`bash
  curl -sS -o /dev/null -w '%{http_code}\\n' http://127.0.0.1:3001/support/embed/frame-policy
  \`\`\`
  Worker API (không gửi token):
  \`\`\`bash
  curl -sS -o /dev/null -w '%{http_code}\\n' -X POST http://127.0.0.1:3001/worker-api/v1/instances
  \`\`\`
  **Mong đợi:** gateway \`404\`; Worker API \`401\` (đang bật theo nấc 1, từ chối vì thiếu token). Worker API trả \`404\` nghĩa là cờ đã bị tắt: dừng, báo Claude.

- [ ] **D4. Worker từ xa kết nối lại.** Sau C1 khoảng 1–2 phút, kiểm tra heartbeat qua \`worker_instances.last_heartbeat_at\` (truy vấn chỉ đọc):
  \`\`\`bash
  psql -h 192.168.250.40 -U aidevteam -d aidevteam -tAc "SELECT name, status, last_heartbeat_at FROM worker_instances ORDER BY last_heartbeat_at DESC NULLS LAST LIMIT 5;"
  \`\`\`
  **Mong đợi:** \`last_heartbeat_at\` cập nhật mới sau giờ deploy. Trên giao diện, trang Worker hiện worker từ xa là **Online**.
${d5Section}
## E. Sau deploy (UAT)

- [ ] **E1. Smoke domain công khai từ máy ngoài VPS** (chỉ GET/HEAD, không đăng nhập, không tự theo redirect). Thay \`<domain>\` bằng domain production:

  Bash (Linux/macOS/Git Bash):
  \`\`\`bash
  curl -sSI https://<domain>/ | grep -iE '^(HTTP/|strict-transport-security|x-content-type-options|content-security-policy)'
  \`\`\`
  PowerShell 5.1 (Windows; \`UNVERIFIED\` — chưa chạy thử trên máy Owner; bọc \`try/catch\` vì PowerShell 5.1 ném lỗi khi gặp 3xx với \`-MaximumRedirection 0\`):
  \`\`\`powershell
  try { $r = Invoke-WebRequest -Uri https://<domain>/ -Method Head -MaximumRedirection 0 -UseBasicParsing } catch { if ($_.Exception.Response) { $r = $_.Exception.Response } else { throw } }; "HTTP $([int]$r.StatusCode)"; 'Strict-Transport-Security','X-Content-Type-Options','Content-Security-Policy' | ForEach-Object { "\${_}: $($r.Headers[$_])" }
  \`\`\`
  **Mong đợi:** \`200\` hoặc redirect về \`/login\` cùng domain; đủ HSTS, \`X-Content-Type-Options\`, CSP.

- [ ] **E2. UAT trên production.** Chỉ dùng dữ liệu giả \`Test …\`. Các mục **chặn**:
  1. Đăng nhập GitHub, vào dashboard. Dữ liệu cũ còn nguyên. Menu trái có 3 nhóm **Làm việc / Theo dõi / Cấu hình**. Thẻ "Bắt đầu nhanh" hiện đúng tiến độ. Đăng xuất rồi đăng nhập lại được.
  2. Vào một dự án: trang tổng quan có checklist thiết lập và các tab Tổng quan / Task / … / Worker. Tab Task mở Kanban, không lỗi.
  3. Bấm **+ Tạo task**, chọn mẫu (ví dụ "Sửa lỗi"): task tạo xong, chuyển sang trang task, hợp đồng đã điền sẵn. Trang task có 3 bước.
  4. Dispatch task giả đó tới worker **mock**: lượt chạy chuyển \`QUEUED\` → \`RUNNING\` → \`SUCCEEDED\` trong khoảng 1 phút, thẻ kết quả hiện chữ tiếng Việt, xem được log.
  5. \`/approvals\` mở được, **không** có nút duyệt (O-07). Release ${ver} hiện trong danh sách manifest (nhờ A8).
  6. Trang \`/guide\` mở được.
  7. \`CẦN CLAUDE ĐIỀN\`: bổ sung các mục UAT cho tính năng mới của Release ${ver}.

  Mục **không chặn**:
  - Trang Worker: worker từ xa hiện Online; bấm "Hướng dẫn kết nối" thấy các khối lệnh có nút sao chép.
  - Trang Tài khoản provider: dán thử chuỗi giả trông như key vào ô Tham chiếu secret → bị chặn với cảnh báo. **Không** dán key thật.

- [ ] **E3. Ký UAT.** Các mục chặn đều đạt thì Owner comment một dòng, không sửa, trên PR manifest:
  \`\`\`text
  /approve-uat ${manifestDigest}
  \`\`\`
  Mục chặn fail thì rollback (mục G) thay vì ký.

## F. Ghi nhận

Gửi Claude:
- **khối tóm tắt** lấy từ lệnh \`sudo cat <evidence_dir>/summary.txt\` ở bước C1 (chỉ gửi khối này, **không** dán toàn bộ output C1);
- kết quả A5 (chỉ tên cờ), A8, A9, D1–${dMax}, E1, E2.

**Không** gửi nội dung \`app.env\`. Claude chạy \`pnpm release:report\` để soạn \`POST_RELEASE_REPORT.md\` và \`APPROVAL_RECORD.md\`.

## G. Rollback

- [ ] **G1. Quay image về ${prevVer} (\`${prevShortSha}\`, api: \`${prevApiImage}\`, web: \`${prevWebImage}\`).**
  \`\`\`bash
  sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready --health-url http://192.168.250.40:3301/health
  \`\`\`
- [ ] **G2.** Kiểm lại D1–${dMax} với bản ${prevVer}.
- Script \`release.sh.${prevVer}\` (A2) giữ để khôi phục nếu cần; \`release.sh\` ${ver} vẫn chạy được với image ${prevVer}.
${rollbackDbNotes}
- Nếu dữ liệu hỏng: tạo DB rỗng, khôi phục file backup bước C1 bằng \`/opt/aidevteam/restore.sh --file <BACKUP_FILE> --target-db <EMPTY_DB> --yes\`, sau khi Owner phê duyệt.
`;
}

export async function runReleaseRunbook(
  argv,
  {
    repoRoot = DEFAULT_REPO_ROOT,
    cwd = process.cwd(),
    releaseShPath: releaseShOverride = null,
    stdout = process.stdout,
    stderr = process.stderr,
  } = {},
) {
  let opts;
  try {
    opts = parseRunbookCliArgs(argv, { repoRoot, cwd });
  } catch (err) {
    stderr.write(`ERROR: ${err.message}\n`);
    return { exitCode: 2 };
  }

  const effectiveReleaseShPath = releaseShOverride ?? opts.releaseShPath;

  let contracts;
  try {
    contracts = await loadReleaseManifestContracts(repoRoot);
  } catch (err) {
    stderr.write(`ERROR: ${err.message}\n`);
    return { exitCode: 2 };
  }

  let current;
  let previous;
  try {
    current = loadAndValidateManifest(opts.manifestPath, "--manifest", contracts.parseReleaseManifest);
    previous = loadAndValidateManifest(opts.prevManifestPath, "--prev-manifest", contracts.parseReleaseManifest);
  } catch (err) {
    stderr.write(`ERROR: ${err.message}\n`);
    return { exitCode: 2 };
  }

  if (current.manifest.migrations.length === 0 && !opts.currentMigration) {
    stderr.write("ERROR: --current-migration NNNN is required when manifest.migrations is empty\n");
    return { exitCode: 2 };
  }

  if (fs.existsSync(opts.outPath) && !opts.force) {
    stderr.write(`ERROR: Output file already exists (use --force to overwrite): ${opts.outPath}\n`);
    return { exitCode: 1 };
  }

  const manifestDigest = contracts.computeReleaseManifestDigest(current.manifest);
  const supportsManifestFlag = releaseShSupportsManifest(effectiveReleaseShPath);

  const markdown = renderRunbookMarkdown({
    manifest: current.manifest,
    apiImage: current.apiImage,
    webImage: current.webImage,
    manifestDigest,
    prevManifest: previous.manifest,
    prevApiImage: previous.apiImage,
    prevWebImage: previous.webImage,
    manifestPr: opts.manifestPr,
    windowInfo: opts.windowInfo,
    expectedFlags: opts.expectedFlags,
    currentMigration: opts.currentMigration,
    supportsManifestFlag,
  });

  try {
    fs.mkdirSync(path.dirname(opts.outPath), { recursive: true });
    fs.writeFileSync(opts.outPath, markdown, { encoding: "utf8", flag: opts.force ? "w" : "wx" });
  } catch (err) {
    if (err instanceof OverwriteError || err?.code === "EEXIST") {
      stderr.write(`ERROR: Output file already exists (use --force to overwrite): ${opts.outPath}\n`);
      return { exitCode: 1 };
    }
    stderr.write(`ERROR: Failed to write ${opts.outPath}: ${err.message}\n`);
    return { exitCode: 1 };
  }

  stdout.write(`Wrote ${opts.outPath}\n`);
  return { exitCode: 0, outPath: opts.outPath, manifestDigest };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  runReleaseRunbook(process.argv.slice(2))
    .then((res) => {
      process.exitCode = res.exitCode;
    })
    .catch((err) => {
      process.stderr.write(`ERROR: ${err.message}\n`);
      process.exitCode = 1;
    });
}
