#!/usr/bin/env bash
# release-prepare.sh — step 1 of the 3-step production release (OPS-15), run BY A HUMAN OPERATOR on the VPS.
#
# Prepares a release described by docs/releases/<X.Y> or <X.Y.Z>/manifest.json and runs release.sh --dry-run.
# It never restarts containers and never changes the running release. Step 2 is the Owner's
# `/approve-production <digest>` comment; step 3 is deploy/release-run.sh.
#
# Usage (as the operator user, NOT with sudo; the script calls sudo itself):
#   release-prepare.sh --manifest-path docs/releases/X.Y[.Z]/manifest.json \
#     --manifest-sha256 <64hex> --release-sh-sha256 <64hex> --manifest-digest sha256:<64hex> \
#     --expected-flags FLAG1,FLAG2|none --prev-env /etc/aidevteam/release-<prev>.env \
#     --not-before "YYYY-MM-DD HH:MM" --github-user-id <id> \
#     [--repo-url URL] [--branch main] [--src DIR] [--org SLUG] [--project SLUG] [--install-changed-scripts]
#
# Rules (CLAUDE.md §2, §9):
#   - Never prints values from app.env: only names of feature flags that are set to `true`.
#   - Never sources/evals any env or state file; never opens the PostgreSQL password file (only passes its path).
#   - Stops (exit 1) at the first failed check with a line starting with "STOP".
#   - Writes a root-owned state file (no secrets) that release-run.sh reads.

set -euo pipefail
umask 077

DEPLOY_DIR="${DEPLOY_DIR:-/opt/aidevteam}"
ETC_DIR="${AIDEVTEAM_ETC_DIR:-/etc/aidevteam}"
STATE_DIR="${RELEASE_STATE_DIR:-/var/lib/aidevteam/release-state}"
FILE_OWNER="${RELEASE_FILE_OWNER:-root}"
SRC_PREFIX="${RELEASE_SRC_PREFIX:-/tmp/aidevteam-src}"

HEX64_RE='^[0-9a-f]{64}$'
DIGEST_RE='^sha256:[0-9a-f]{64}$'
SHA40_RE='^[0-9a-f]{40}$'
VERSION_RE='^[0-9]+\.[0-9]+\.[0-9]+$'
MPATH_RE='^docs/releases/[0-9]+\.[0-9]+(\.[0-9]+)?/manifest\.json$'
API_IMAGE_RE='^ghcr\.io/[a-z0-9][a-z0-9-]*/aidevteam-api@sha256:[0-9a-f]{64}$'
WEB_IMAGE_RE='^ghcr\.io/[a-z0-9][a-z0-9-]*/aidevteam-web@sha256:[0-9a-f]{64}$'
MIGRATION_RE='^[0-9]{4}_[a-z0-9_]+$'
FLAG_RE='^[A-Z][A-Z0-9_]*$'
SLUG_RE='^[a-z0-9][a-z0-9-]{1,62}$'
REPO_URL_RE='^https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+\.git$'
ABS_PATH_RE='^/[A-Za-z0-9._/-]+$'
NOT_BEFORE_RE='^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}$'
PGHOST_RE='^[A-Za-z0-9]([A-Za-z0-9._:-]*[A-Za-z0-9])?$'
PGIDENT_RE='^[A-Za-z_][A-Za-z0-9_-]{0,62}$'
PLACEHOLDER_APPROVAL="https://github.com/example/example/pull/1#issuecomment-1"

readonly -a KNOWN_FLAGS=(
  GITHUB_ISSUES_ENABLED CLAUDE_PR_REVIEW_ENABLED GITHUB_CHECKS_PUBLISH_ENABLED GITHUB_RECONCILE_ENABLED
  CLAUDE_MANAGER_ENABLED MOCK_WORKER_ENABLED GITHUB_WEBHOOK_ENABLED GITHUB_SYNC_ENABLED
  RELEASE_APPROVAL_VERIFY_ENABLED SUPPORT_GATEWAY_ENABLED SUPPORT_RETENTION_ENABLED WORKER_API_ENABLED
  WORKER_API_CODING_ENABLED WORKER_API_PUBLISH_ENABLED CODING_RUNNER_ENABLED CODING_RUNNER_REPO_SYNC_ENABLED
  CODING_RUNNER_PUBLISH_ENABLED NOTIFICATION_EMAIL_ENABLED NOTIFICATION_RULES_ENABLED SDK_AGENT_ENABLED
  GEMINI_CODING_ENABLED
  SUPPORT_EVIDENCE_CONNECTORS_ENABLED
  WORKER_INSTANCE_RETENTION_ENABLED
  DOCS_DRAFT_ENABLED
)
# Deploy scripts compared between the VPS and the cloned repo (release.sh is always installed).
readonly -a OTHER_SCRIPTS=(deploy.sh compose.yaml smoke.sh backup.sh restore.sh collect-evidence.sh)

ok() { echo "OK   $*"; }
stop() { echo "STOP $*" >&2; exit 1; }
usage() { sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }

MANIFEST_PATH="" MANIFEST_SHA="" RELEASE_SH_SHA="" MANIFEST_DIGEST="" EXPECTED_FLAGS_ARG=""
PREV_ENV="" NOT_BEFORE="" GITHUB_USER_ID="" INSTALL_CHANGED=0
REPO_URL="https://github.com/residoken-wq/aidevteam.git" BRANCH="main" SRC=""
ORG="conix" PROJECT="aidevteam"

while [ $# -gt 0 ]; do
  case "$1" in
    --manifest-path)    MANIFEST_PATH="${2:-}"; shift 2 ;;
    --manifest-sha256)  MANIFEST_SHA="${2:-}"; shift 2 ;;
    --release-sh-sha256) RELEASE_SH_SHA="${2:-}"; shift 2 ;;
    --manifest-digest)  MANIFEST_DIGEST="${2:-}"; shift 2 ;;
    --expected-flags)   EXPECTED_FLAGS_ARG="${2:-}"; shift 2 ;;
    --prev-env)         PREV_ENV="${2:-}"; shift 2 ;;
    --not-before)       NOT_BEFORE="${2:-}"; shift 2 ;;
    --github-user-id)   GITHUB_USER_ID="${2:-}"; shift 2 ;;
    --repo-url)         REPO_URL="${2:-}"; shift 2 ;;
    --branch)           BRANCH="${2:-}"; shift 2 ;;
    --src)              SRC="${2:-}"; shift 2 ;;
    --org)              ORG="${2:-}"; shift 2 ;;
    --project)          PROJECT="${2:-}"; shift 2 ;;
    --install-changed-scripts) INSTALL_CHANGED=1; shift ;;
    -h|--help)          usage ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

# ---------- argument validation (exit 2) ----------
bad_arg() { echo "invalid argument: $*" >&2; exit 2; }
[[ "$MANIFEST_PATH" =~ $MPATH_RE ]] || bad_arg "--manifest-path must look like docs/releases/X.Y/manifest.json or docs/releases/X.Y.Z/manifest.json"
[[ "$MANIFEST_SHA" =~ $HEX64_RE ]] || bad_arg "--manifest-sha256 must be 64 lowercase hex"
[[ "$RELEASE_SH_SHA" =~ $HEX64_RE ]] || bad_arg "--release-sh-sha256 must be 64 lowercase hex"
[[ "$MANIFEST_DIGEST" =~ $DIGEST_RE ]] || bad_arg "--manifest-digest must be sha256:<64hex>"
[[ "$PREV_ENV" =~ $ABS_PATH_RE && "$PREV_ENV" != *..* ]] || bad_arg "--prev-env must be an absolute path"
[[ "$NOT_BEFORE" =~ $NOT_BEFORE_RE ]] || bad_arg "--not-before must be \"YYYY-MM-DD HH:MM\" (Asia/Ho_Chi_Minh)"
TZ=Asia/Ho_Chi_Minh date -d "$NOT_BEFORE" +%s >/dev/null 2>&1 || bad_arg "--not-before is not a valid time"
[[ "$GITHUB_USER_ID" =~ ^[0-9]{1,20}$ ]] || bad_arg "--github-user-id must be a numeric GitHub user ID"
[[ "$REPO_URL" =~ $REPO_URL_RE ]] || bad_arg "--repo-url must be https://github.com/<owner>/<repo>.git"
[[ "$BRANCH" =~ ^[A-Za-z0-9._/-]+$ ]] || bad_arg "--branch"
[[ "$SRC_PREFIX" =~ $ABS_PATH_RE && "$SRC_PREFIX" != *..* ]] || bad_arg "RELEASE_SRC_PREFIX must be an absolute path"
RELEASE_XY="${MANIFEST_PATH#docs/releases/}"; RELEASE_XY="${RELEASE_XY%/manifest.json}"
# Per-release source dir owned by the operator (an older shared /tmp/aidevteam-src may belong to root).
DEFAULT_SRC="$SRC_PREFIX-$RELEASE_XY"
[ -n "$SRC" ] || SRC="$DEFAULT_SRC"
[[ "$SRC" =~ $ABS_PATH_RE && "$SRC" != *..* && "$SRC" != "/" ]] || bad_arg "--src must be an absolute path"
[[ "$ORG" =~ $SLUG_RE ]] || bad_arg "--org"
[[ "$PROJECT" =~ $SLUG_RE ]] || bad_arg "--project"
EXPECTED_FLAGS=""
if [ "$EXPECTED_FLAGS_ARG" != "none" ]; then
  [ -n "$EXPECTED_FLAGS_ARG" ] || bad_arg "--expected-flags FLAG1,FLAG2 or none"
  IFS=',' read -r -a _flags <<< "$EXPECTED_FLAGS_ARG"
  for f in "${_flags[@]}"; do
    [[ "$f" =~ $FLAG_RE ]] || bad_arg "invalid flag name: $f"
    printf '%s\n' "${KNOWN_FLAGS[@]}" | grep -qxF "$f" || bad_arg "unknown flag (not in release.sh allowlist): $f"
  done
  EXPECTED_FLAGS="$(printf '%s\n' "${_flags[@]}" | sort -u | tr '\n' ',' | sed 's/,$//')"
fi

[ "$(id -u)" != 0 ] || stop "run as the operator user, not with sudo (the script calls sudo itself)"
sudo -v || stop "sudo is required"
ME="$(id -un)"

# Read-only psql as root with PGHOST/PGUSER/PGDATABASE/PGPASSFILE from the release-env (the same settings
# backup.sh uses). Values are validated, never sourced; the password file is only passed by path; -w never prompts.
PG_ENV=()
pg_load() {
  local line key val have=""
  PG_ENV=()
  while IFS= read -r line; do
    key="${line%%=*}"; val="${line#*=}"
    case "$key" in
      PGHOST) [[ "$val" =~ $PGHOST_RE && "$val" != *..* ]] || return 1 ;;
      PGUSER|PGDATABASE) [[ "$val" =~ $PGIDENT_RE ]] || return 1 ;;
      PGPASSFILE) [[ "$val" =~ $ABS_PATH_RE && "$val" != *..* ]] || return 1 ;;
      *) continue ;;
    esac
    PG_ENV+=("$key=$val"); have="$have $key"
  done < <(sudo grep -E '^(PGHOST|PGUSER|PGDATABASE|PGPASSFILE)=' "$1" 2>/dev/null || true)
  for key in PGHOST PGUSER PGDATABASE; do
    if [[ " $have " != *" $key "* ]]; then return 1; fi
  done
}
q() { sudo env "${PG_ENV[@]}" psql -w -tAc "$1"; }

# ---------- A1: source + checksums ----------
echo "== A1 source"
if [ -e "$SRC" ]; then
  if [ "$(stat -c %U "$SRC")" = "$ME" ]; then
    rm -rf -- "$SRC"
  elif [ "$SRC" = "$DEFAULT_SRC" ]; then
    # Left by an earlier run as root: only the exact default per-release path is removed with sudo.
    sudo rm -rf -- "$DEFAULT_SRC"
  else
    stop "A1 $SRC exists and is not owned by $ME; remove it or pass another --src"
  fi
fi
git clone -q --depth 1 --branch "$BRANCH" "$REPO_URL" "$SRC" || stop "A1 git clone failed"
echo "     $BRANCH=$(git -C "$SRC" rev-parse --short HEAD) src=$SRC"
MANIFEST_FILE="$SRC/$MANIFEST_PATH"
[ -f "$MANIFEST_FILE" ] || stop "A1 $MANIFEST_PATH not found on $BRANCH (merge the manifest PR first)"
got="$(sha256sum "$MANIFEST_FILE" | cut -d' ' -f1)"
[ "$got" = "$MANIFEST_SHA" ] || stop "A1 manifest.json sha256 mismatch (got $got)"
got="$(sha256sum "$SRC/deploy/release.sh" | cut -d' ' -f1)"
[ "$got" = "$RELEASE_SH_SHA" ] || stop "A1 deploy/release.sh sha256 mismatch (got $got)"
ok "A1 checksums manifest.json + release.sh"

# ---------- A1b: parse manifest ----------
if python3 -I -c "import json" >/dev/null 2>&1; then
  PARSED="$(python3 -I - "$MANIFEST_FILE" <<'PY'
import json, sys
m = json.load(open(sys.argv[1], encoding="utf-8"))
imgs = {i["name"]: i["ref"] for i in m["images"]}
print("VERSION=" + m["release_version"])
print("TARGET_SHA=" + m["target_sha"])
print("API=" + imgs.get("api", ""))
print("WEB=" + imgs.get("web", ""))
print("MIGRATIONS=" + ",".join(m.get("migrations") or []))
PY
)" || stop "A1b cannot parse manifest.json"
elif node -e "" >/dev/null 2>&1; then
  PARSED="$(node -e '
const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
const imgs = Object.fromEntries(m.images.map((i) => [i.name, i.ref]));
console.log("VERSION=" + m.release_version);
console.log("TARGET_SHA=" + m.target_sha);
console.log("API=" + (imgs.api || ""));
console.log("WEB=" + (imgs.web || ""));
console.log("MIGRATIONS=" + (m.migrations || []).join(","));
' "$MANIFEST_FILE")" || stop "A1b cannot parse manifest.json"
else
  stop "A1b neither python3 nor node found (release.sh --manifest needs one)"
fi
field() { printf '%s\n' "$PARSED" | sed -n "s/^$1=//p" | head -n 1; }
VERSION="$(field VERSION)"; TARGET_SHA="$(field TARGET_SHA)"
API_IMAGE="$(field API)"; WEB_IMAGE="$(field WEB)"; MIGRATIONS="$(field MIGRATIONS)"
[[ "$VERSION" =~ $VERSION_RE ]] || stop "A1b invalid release_version in manifest: $VERSION"
[[ "$TARGET_SHA" =~ $SHA40_RE ]] || stop "A1b invalid target_sha in manifest"
[[ "$API_IMAGE" =~ $API_IMAGE_RE ]] || stop "A1b invalid api image in manifest"
[[ "$WEB_IMAGE" =~ $WEB_IMAGE_RE ]] || stop "A1b invalid web image in manifest"
MIG_LIST=()
if [ -n "$MIGRATIONS" ]; then
  IFS=',' read -r -a MIG_LIST <<< "$MIGRATIONS"
  for m in "${MIG_LIST[@]}"; do [[ "$m" =~ $MIGRATION_RE ]] || stop "A1b invalid migration name in manifest: $m"; done
fi
ok "A1b manifest release_version=$VERSION target_sha=$TARGET_SHA migrations=${MIGRATIONS:-none}"

RELEASE_ENV="$ETC_DIR/release-$VERSION.env"
[ "$PREV_ENV" != "$RELEASE_ENV" ] || stop "--prev-env must be the previous release's env, not $RELEASE_ENV"

# ---------- A1c: release window + tolerance policy check (before any host change) ----------
POLICY_FILE="$SRC/policies/approval-policy.yaml"
[ -f "$POLICY_FILE" ] || stop "A1c missing $POLICY_FILE"
POLICY_PARSED="$(awk '
  function ltrim(s) { sub(/^[ \t]+/, "", s); return s }
  function rtrim(s) { sub(/[ \t]+$/, "", s); return s }
  function trim(s)  { return rtrim(ltrim(s)) }
  function parse_scalar(raw,    q, rest, i, c, val) {
    raw = trim(raw)
    if (raw == "") return ""
    q = substr(raw, 1, 1)
    if (q == "\047") {
      val = ""
      i = 2
      while (i <= length(raw)) {
        c = substr(raw, i, 1)
        if (c == "\047") {
          if (i < length(raw) && substr(raw, i + 1, 1) == "\047") {
            val = val "\047"
            i += 2
            continue
          }
          rest = trim(substr(raw, i + 1))
          if (rest != "" && substr(rest, 1, 1) != "#") { parse_err = 1; return "" }
          return val
        }
        val = val c
        i++
      }
      parse_err = 1
      return ""
    } else if (q == "\"") {
      val = ""
      i = 2
      while (i <= length(raw)) {
        c = substr(raw, i, 1)
        if (c == "\\") {
          if (i >= length(raw)) { parse_err = 1; return "" }
          val = val substr(raw, i + 1, 1)
          i += 2
          continue
        }
        if (c == "\"") {
          rest = trim(substr(raw, i + 1))
          if (rest != "" && substr(rest, 1, 1) != "#") { parse_err = 1; return "" }
          return val
        }
        val = val c
        i++
      }
      parse_err = 1
      return ""
    } else {
      if (substr(raw, 1, 1) == "#") return ""
      sub(/[ \t]+#.*$/, "", raw)
      return trim(raw)
    }
  }
  BEGIN {
    in_rt = 0; seen_rt = 0; rt_indent = -1
    in_win = 0; win_indent = -1
    seen_win = 0; seen_tol = 0
    win_count = 0; tol_val = ""
    parse_err = 0
  }
  {
    gsub(/\r$/, "")
    if ($0 ~ /^ *\t/) { parse_err = 1; exit 1 }
    if ($0 ~ /^[ ]*(#.*)?$/) next
    match($0, /^ */)
    indent = RLENGTH
    content = substr($0, indent + 1)

    if (indent == 0) {
      in_win = 0
      if (content ~ /^release_train:[ \t]*(#.*)?$/) {
        seen_rt++
        if (seen_rt > 1) { parse_err = 1; exit 1 }
        in_rt = 1
        rt_indent = -1
        next
      }
      in_rt = 0
      next
    }

    if (!in_rt) next
    if (rt_indent < 0) rt_indent = indent

    if (in_win) {
      if (indent >= win_indent && content ~ /^-[ \t]*(#.*)?$/) { parse_err = 1; exit 1 }
      if (indent >= win_indent && content ~ /^-[ \t]+/) {
        item_raw = content
        sub(/^-[ \t]+/, "", item_raw)
        item = parse_scalar(item_raw)
        if (parse_err || item !~ /^([01][0-9]|2[0-3]):[0-5][0-9]$/) { parse_err = 1; exit 1 }
        if (!(item in win_seen)) {
          win_seen[item] = 1
          win_list[++win_count] = item
        }
        next
      }
      in_win = 0
    }

    if (indent < rt_indent) { parse_err = 1; exit 1 }
    if (indent > rt_indent) next

    if (content ~ /^execution_windows_local:[ \t]*(#.*)?$/) {
      seen_win++
      if (seen_win > 1) { parse_err = 1; exit 1 }
      in_win = 1
      win_indent = indent
      next
    }
    if (content ~ /^execution_windows_local:/) {
      seen_win++
      if (seen_win > 1) { parse_err = 1; exit 1 }
      v = content
      sub(/^execution_windows_local:[ \t]*/, "", v)
      if (v ~ /^\[/) {
        close_b = index(v, "]")
        if (close_b == 0) { parse_err = 1; exit 1 }
        rest = trim(substr(v, close_b + 1))
        if (rest != "" && substr(rest, 1, 1) != "#") { parse_err = 1; exit 1 }
        inner = trim(substr(v, 2, close_b - 2))
        if (inner == "") { parse_err = 1; exit 1 }
        n = split(inner, parts, ",")
        for (k = 1; k <= n; k++) {
          item = parse_scalar(parts[k])
          if (parse_err || item !~ /^([01][0-9]|2[0-3]):[0-5][0-9]$/) { parse_err = 1; exit 1 }
          if (!(item in win_seen)) {
            win_seen[item] = 1
            win_list[++win_count] = item
          }
        }
        next
      }
      parse_err = 1; exit 1
    }
    if (content ~ /^early_deploy_tolerance_minutes:[ \t]*(#.*)?$/) { parse_err = 1; exit 1 }
    if (content ~ /^early_deploy_tolerance_minutes:/) {
      seen_tol++
      if (seen_tol > 1) { parse_err = 1; exit 1 }
      v = content
      sub(/^early_deploy_tolerance_minutes:[ \t]*/, "", v)
      tol_val = parse_scalar(v)
      if (parse_err || tol_val !~ /^[0-9]+$/) { parse_err = 1; exit 1 }
      next
    }
  }
  END {
    if (parse_err || seen_rt != 1 || seen_win != 1 || seen_tol != 1 || win_count < 1) exit 1
    wins = win_list[1]
    for (k = 2; k <= win_count; k++) wins = wins ", " win_list[k]
    print "WINDOWS=" wins
    print "TOLERANCE=" tol_val
  }
' "$POLICY_FILE")" || stop "A1c missing or malformed release_train.execution_windows_local / early_deploy_tolerance_minutes in policies/approval-policy.yaml"
ALLOWED_WINDOWS="$(printf '%s\n' "$POLICY_PARSED" | sed -n 's/^WINDOWS=//p' | head -n 1)"
TOLERANCE_MIN="$(printf '%s\n' "$POLICY_PARSED" | sed -n 's/^TOLERANCE=//p' | head -n 1)"
[ -n "$ALLOWED_WINDOWS" ] && [[ "$TOLERANCE_MIN" =~ ^[0-9]+$ ]] \
  || stop "A1c missing or malformed release_train policy values in policies/approval-policy.yaml"

RUN_SCRIPT="$SRC/deploy/release-run.sh"
[ -f "$RUN_SCRIPT" ] || stop "A1c missing $RUN_SCRIPT"
RUN_EARLY_SECONDS="$(awk '
  function ltrim(s) { sub(/^[ \t]+/, "", s); return s }
  function rtrim(s) { sub(/[ \t]+$/, "", s); return s }
  function trim(s)  { return rtrim(ltrim(s)) }
  function parse_scalar(raw,    q, rest, i, c, val) {
    raw = trim(raw)
    if (raw == "") return ""
    q = substr(raw, 1, 1)
    if (q == "\047") {
      val = ""
      for (i = 2; i <= length(raw); i++) {
        c = substr(raw, i, 1)
        if (c == "\047") {
          rest = trim(substr(raw, i + 1))
          if (rest != "" && substr(rest, 1, 1) != "#") { parse_err = 1; return "" }
          return val
        }
        val = val c
      }
      parse_err = 1; return ""
    } else if (q == "\"") {
      val = ""
      for (i = 2; i <= length(raw); i++) {
        c = substr(raw, i, 1)
        if (c == "\"") {
          rest = trim(substr(raw, i + 1))
          if (rest != "" && substr(rest, 1, 1) != "#") { parse_err = 1; return "" }
          return val
        }
        val = val c
      }
      parse_err = 1; return ""
    } else {
      if (substr(raw, 1, 1) == "#") return ""
      sub(/[ \t]+#.*$/, "", raw)
      return trim(raw)
    }
  }
  BEGIN { count = 0; parse_err = 0; val = "" }
  { gsub(/\r$/, "") }
  /^[ \t]*EARLY_SECONDS=/ {
    count++
    raw = $0
    sub(/^[ \t]*EARLY_SECONDS=/, "", raw)
    val = parse_scalar(raw)
    if (parse_err || val !~ /^[0-9]+$/) { parse_err = 1; exit 1 }
  }
  END {
    if (parse_err || count != 1) exit 1
    print val
  }
' "$RUN_SCRIPT")" || stop "A1c missing or malformed EARLY_SECONDS in deploy/release-run.sh"
EXPECTED_EARLY_SECONDS=$(( 10#$TOLERANCE_MIN * 60 ))
[ "$EXPECTED_EARLY_SECONDS" -eq "$((10#$RUN_EARLY_SECONDS))" ] \
  || stop "A1c early_deploy_tolerance_minutes (${TOLERANCE_MIN}m = ${EXPECTED_EARLY_SECONDS}s) differs from EARLY_SECONDS ($RUN_EARLY_SECONDS) in deploy/release-run.sh"

NB_HHMM="${NOT_BEFORE##* }"
win_matched=0
IFS=',' read -r -a _allowed_wins <<< "${ALLOWED_WINDOWS// /}"
for w in "${_allowed_wins[@]}"; do
  if [ "$NB_HHMM" = "$w" ]; then win_matched=1; break; fi
done
[ "$win_matched" -eq 1 ] \
  || stop "A1c --not-before time '$NB_HHMM' is not an allowed release window (${ALLOWED_WINDOWS}); pass the window itself (release-run.sh already allows ${TOLERANCE_MIN} minutes early tolerance)"
ok "A1c --not-before window $NB_HHMM (allowed: ${ALLOWED_WINDOWS}, early tolerance: ${TOLERANCE_MIN}m)"

# ---------- A2: install release.sh, compare other deploy scripts ----------
echo "== A2 deploy scripts"
if ! sudo test -e "$DEPLOY_DIR/release.sh.before-$VERSION" && sudo test -e "$DEPLOY_DIR/release.sh"; then
  sudo cp -a "$DEPLOY_DIR/release.sh" "$DEPLOY_DIR/release.sh.before-$VERSION"
fi
sudo install -o "$FILE_OWNER" -g "$FILE_OWNER" -m 755 "$SRC/deploy/release.sh" "$DEPLOY_DIR/release.sh"
got="$(sudo sha256sum "$DEPLOY_DIR/release.sh" | cut -d' ' -f1)"
[ "$got" = "$RELEASE_SH_SHA" ] || stop "A2 installed release.sh sha256 mismatch"
changed=()
for f in "${OTHER_SCRIPTS[@]}"; do
  [ -f "$SRC/deploy/$f" ] || continue
  a="$(sudo sha256sum "$DEPLOY_DIR/$f" 2>/dev/null | cut -d' ' -f1 || true)"
  b="$(sha256sum "$SRC/deploy/$f" | cut -d' ' -f1)"
  [ "$a" = "$b" ] || changed+=("$f")
done
if [ "${#changed[@]}" -gt 0 ]; then
  if [ "$INSTALL_CHANGED" -ne 1 ]; then
    stop "A2 deploy scripts differ from the repo: ${changed[*]} (check RELEASE_MANIFEST.md; rerun with --install-changed-scripts to install them)"
  fi
  for f in "${changed[@]}"; do
    mode=755; [ "$f" = compose.yaml ] && mode=644
    if sudo test -e "$DEPLOY_DIR/$f" && ! sudo test -e "$DEPLOY_DIR/$f.before-$VERSION"; then
      sudo cp -a "$DEPLOY_DIR/$f" "$DEPLOY_DIR/$f.before-$VERSION"
    fi
    sudo install -o "$FILE_OWNER" -g "$FILE_OWNER" -m "$mode" "$SRC/deploy/$f" "$DEPLOY_DIR/$f"
    echo "     installed $f (previous copy: $f.before-$VERSION)"
  done
fi
for f in release-prepare.sh release-run.sh; do
  if [ -f "$SRC/deploy/$f" ]; then
    sudo install -o "$FILE_OWNER" -g "$FILE_OWNER" -m 755 "$SRC/deploy/$f" "$DEPLOY_DIR/$f"
  fi
done
ok "A2 release.sh, release-prepare.sh, release-run.sh installed; other deploy scripts match the repo"

# ---------- A3: release-env ----------
echo "== A3 release-env"
if ! sudo test -e "$RELEASE_ENV"; then
  sudo test -f "$PREV_ENV" || stop "A3 previous release-env not found: $PREV_ENV"
  sudo cp -a "$PREV_ENV" "$RELEASE_ENV"
fi
sudo sed -i -e "s#^API_IMAGE=.*#API_IMAGE=$API_IMAGE#" -e "s#^WEB_IMAGE=.*#WEB_IMAGE=$WEB_IMAGE#" "$RELEASE_ENV"
[ "$(sudo grep -cxF -e "API_IMAGE=$API_IMAGE" -e "WEB_IMAGE=$WEB_IMAGE" "$RELEASE_ENV" || true)" = 2 ] \
  || stop "A3 API_IMAGE/WEB_IMAGE lines in $RELEASE_ENV are wrong"
perm="$(sudo stat -c '%U:%G %a' "$RELEASE_ENV")"
[ "$perm" = "$FILE_OWNER:$FILE_OWNER 600" ] || stop "A3 $RELEASE_ENV must be $FILE_OWNER:$FILE_OWNER 600 (got $perm)"
pg_load "$RELEASE_ENV" || stop "A3 $RELEASE_ENV needs valid PGHOST, PGUSER, PGDATABASE (and PGPASSFILE, as for backup.sh)"
ok "A3 $RELEASE_ENV"

# ---------- A4: pull ----------
echo "== A4 pull images"
sudo docker pull -q "$API_IMAGE" >/dev/null || stop "A4 docker pull api failed"
sudo docker pull -q "$WEB_IMAGE" >/dev/null || stop "A4 docker pull web failed"
ok "A4 images pulled"

# ---------- A5: flags (names only) ----------
echo "== A5 enabled feature flags (names only)"
flag_re="^($(IFS='|'; echo "${KNOWN_FLAGS[*]}"))=true\$"
ON="$(sudo grep -oE "$flag_re" "$ETC_DIR/app.env" 2>/dev/null | cut -d= -f1 | sort -u | tr '\n' ',' | sed 's/,$//' || true)"
[ "$ON" = "$EXPECTED_FLAGS" ] || stop "A5 enabled flags differ: got '${ON:-none}', expected '${EXPECTED_FLAGS:-none}'"
ok "A5 ${ON:-none}"

# ---------- A6: migrations ----------
echo "== A6 migrations"
CUR="$(q "SELECT version||'|'||name FROM schema_migrations ORDER BY version DESC LIMIT 1;")" \
  || stop "A6 psql failed (check PGHOST/PGUSER/PGDATABASE/PGPASSFILE in $RELEASE_ENV)"
[[ "$CUR" =~ ^[0-9]{4}\|[a-z0-9_]+$ ]] || stop "A6 unexpected schema_migrations output: $CUR"
cur_num=$((10#${CUR%%|*}))
if [ "${#MIG_LIST[@]}" -gt 0 ]; then
  first="${MIG_LIST[0]}"; last="${MIG_LIST[0]}"
  for m in "${MIG_LIST[@]}"; do
    if [ "$((10#${m%%_*}))" -lt "$((10#${first%%_*}))" ]; then first="$m"; fi
    if [ "$((10#${m%%_*}))" -gt "$((10#${last%%_*}))" ]; then last="$m"; fi
  done
  [ "$cur_num" -lt "$((10#${first%%_*}))" ] || stop "A6 database is at $CUR; manifest migration $first is already applied or skipped"
  EXPECTED_MIGRATION="${last%%_*}|${last#*_}"
else
  EXPECTED_MIGRATION="$CUR"
fi
ok "A6 current $CUR, expected after release $EXPECTED_MIGRATION"

# ---------- A7: dry-run ----------
echo "== A7 release.sh --dry-run"
DRYLOG="$(mktemp)"
if ! sudo "$DEPLOY_DIR/release.sh" --release-env "$RELEASE_ENV" --approval-ref "$PLACEHOLDER_APPROVAL" \
    --manual-approval --dry-run --manifest "$MANIFEST_FILE" > "$DRYLOG" 2>&1; then
  tail -n 20 "$DRYLOG"; stop "A7 dry-run failed (log $DRYLOG)"
fi
grep -qF "Manifest OK (release_version=$VERSION, target_sha=$TARGET_SHA)" "$DRYLOG" || stop "A7 no 'Manifest OK' line (log $DRYLOG)"
grep -qF "MANUAL APPROVAL MODE" "$DRYLOG" || stop "A7 no 'MANUAL APPROVAL MODE' line (log $DRYLOG)"
grep -qF "[8/8]" "$DRYLOG" || stop "A7 did not reach step 8/8 (log $DRYLOG)"
! grep -q "ERROR" "$DRYLOG" || stop "A7 ERROR in dry-run (log $DRYLOG)"
rm -f "$DRYLOG"
ok "A7 dry-run"

# ---------- A8: register manifest with the running api image ----------
echo "== A8 register manifest"
RUNNING_API="$(sudo grep -E '^IMAGE_API=' "$DEPLOY_DIR/release.env" | head -n 1 | cut -d= -f2- || true)"
[[ "$RUNNING_API" =~ $API_IMAGE_RE ]] || stop "A8 cannot read IMAGE_API of the running release from $DEPLOY_DIR/release.env"
OUT="$(sudo docker run --rm --network host --env-file "$ETC_DIR/app.env" \
  -v "$MANIFEST_FILE:/tmp/manifest.json:ro" "$RUNNING_API" \
  node node_modules/@aidevteam/db/dist/admin-cli.js release manifest create "$ORG" "$PROJECT" /tmp/manifest.json "$GITHUB_USER_ID" 2>&1)" \
  || { printf '%s\n' "$OUT" | tail -n 5; stop "A8 manifest registration failed"; }
printf '%s\n' "$OUT" | grep -qF "digest=$MANIFEST_DIGEST target_sha=$TARGET_SHA" \
  || { printf '%s\n' "$OUT" | tail -n 5; stop "A8 registered digest differs from --manifest-digest"; }
ok "A8 $(printf '%s\n' "$OUT" | grep -F 'digest=' | tail -n 1)"

# ---------- A9: no remote_coding run in flight ----------
echo "== A9 remote_coding runs in flight"
N="$(q "SELECT count(*) FROM agent_runs r JOIN workers w ON w.id = r.worker_id WHERE w.type = 'remote_coding' AND r.status IN ('QUEUED', 'RUNNING');")" || stop "A9 psql failed"
[ "$N" = 0 ] || stop "A9 $N remote_coding run(s) QUEUED/RUNNING: wait or cancel them in the UI, then rerun"
TOTAL_WORKERS="$(q "SELECT count(*) FROM worker_instances;")" || stop "A9 psql failed"
[[ "$TOTAL_WORKERS" =~ ^[0-9]+$ ]] || stop "A9 unexpected worker_instances count: $TOTAL_WORKERS"
REMOTE_WORKERS="$(q "SELECT count(*) FROM worker_instances WHERE last_heartbeat_at > now() - interval '15 minutes';")" || stop "A9 psql failed"
[[ "$REMOTE_WORKERS" =~ ^[0-9]+$ ]] || stop "A9 unexpected active worker_instances count: $REMOTE_WORKERS"
ok "A9 0 runs in flight; $REMOTE_WORKERS active remote worker instance(s) (heartbeat < 15 min), $TOTAL_WORKERS registered"

# ---------- state ----------
sudo install -d -o "$FILE_OWNER" -g "$FILE_OWNER" -m 700 "$STATE_DIR"
STATE_FILE="$STATE_DIR/$VERSION.state"
{
  echo "VERSION=$VERSION"
  echo "MANIFEST_DIGEST=$MANIFEST_DIGEST"
  echo "MANIFEST_FILE=$MANIFEST_FILE"
  echo "MANIFEST_SHA256=$MANIFEST_SHA"
  echo "RELEASE_SH_SHA256=$RELEASE_SH_SHA"
  echo "TARGET_SHA=$TARGET_SHA"
  echo "API_IMAGE=$API_IMAGE"
  echo "WEB_IMAGE=$WEB_IMAGE"
  echo "RELEASE_ENV=$RELEASE_ENV"
  echo "EXPECTED_FLAGS=$EXPECTED_FLAGS"
  echo "EXPECTED_MIGRATION=$EXPECTED_MIGRATION"
  echo "NOT_BEFORE=$NOT_BEFORE"
  echo "REMOTE_WORKERS=$REMOTE_WORKERS"
  echo "PREPARED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
} | sudo tee "$STATE_FILE" >/dev/null
sudo chmod 600 "$STATE_FILE"
ok "state $STATE_FILE"

echo
echo "STEP 1 DONE for $VERSION. Step 2: the Owner comments exactly one line on the manifest PR (do not edit it afterwards):"
echo
echo "/approve-production $MANIFEST_DIGEST"
echo
echo "Step 3 (not earlier than ${TOLERANCE_MIN} minutes before $NOT_BEFORE Asia/Ho_Chi_Minh):"
echo "  $DEPLOY_DIR/release-run.sh --version $VERSION --approval-ref \"<link to that comment>\""
