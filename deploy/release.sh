#!/usr/bin/env bash
# release.sh — single-command production/staging release wrapper run BY A HUMAN OPERATOR on the VPS.
#
# Combines preflight, image pull, feature-flag check, DB backup, migration, deploy.sh, smoke.sh, and summary
# without modifying the behavior of deploy.sh, backup.sh, or smoke.sh.
#
# Usage:
#   release.sh --release-env <file> --approval-ref <url> [--manual-approval] [--dry-run] [--skip-public-smoke]
#
# Rules enforced here (OPS-04, CLAUDE.md §2, §9):
#   - Never uses `source`/`.`/`eval` on release-env; parses KEY=VALUE lines with strict allowlist & regexes.
#   - Requires release-env to be a regular non-symlink file owned by root and not group/other writable.
#   - Never reads APP_ENV_FILE or .pgpass; only passes APP_ENV_FILE to `docker run --env-file`.
#   - Images must be immutable @sha256:<64 hex> digests; approval-ref must be a GitHub PR comment URL.
#   - Never runs `migrate down` automatically.

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEFAULT_DEPLOY_DIR=/opt/aidevteam
DEFAULT_PROJECT=aidevteam
DEPLOY_DIR="${DEPLOY_DIR:-$DEFAULT_DEPLOY_DIR}"
PROJECT="${COMPOSE_PROJECT:-$DEFAULT_PROJECT}"
PROJECT_FILE="$DEPLOY_DIR/.compose-project"
LOG_FILE="$DEPLOY_DIR/deploy.log"
LOCK_FILE="$DEPLOY_DIR/.release.lock"

IMAGE_RE='^ghcr\.io/[a-z0-9][a-z0-9-]*/aidevteam-([a-z][a-z0-9-]*)@sha256:[0-9a-f]{64}$'
API_IMAGE_RE='^ghcr\.io/[a-z0-9][a-z0-9-]*/aidevteam-api@sha256:[0-9a-f]{64}$'
WEB_IMAGE_RE='^ghcr\.io/[a-z0-9][a-z0-9-]*/aidevteam-web@sha256:[0-9a-f]{64}$'
APPROVAL_RE='^https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/pull/[0-9]+#issuecomment-[0-9]+$'
HEALTH_RE='^https?://[A-Za-z0-9.:-]+(/[A-Za-z0-9._~/-]*)?$'
URL_RE='^https?://([A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?)(:([0-9]{1,5}))?$'
HTTPS_URL_RE='^https://([A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?)(:([0-9]{1,5}))?$'
ABS_PATH_RE='^/[A-Za-z0-9._/-]+$'
PGHOST_RE='^[A-Za-z0-9]([A-Za-z0-9._:-]*[A-Za-z0-9])?$'
PGIDENT_RE='^[A-Za-z_][A-Za-z0-9_-]{0,62}$'
SLUG_RE='^[a-z0-9][a-z0-9-]{1,62}$'
DIGEST_RE='^sha256:[0-9a-f]{64}$'
SHA40_RE='^[0-9a-f]{40}$'
RUN_ID_RE='^[0-9]{1,20}$'

readonly -a FEATURE_FLAGS=(
  GITHUB_ISSUES_ENABLED
  CLAUDE_PR_REVIEW_ENABLED
  GITHUB_CHECKS_PUBLISH_ENABLED
  GITHUB_RECONCILE_ENABLED
  CLAUDE_MANAGER_ENABLED
  MOCK_WORKER_ENABLED
  GITHUB_WEBHOOK_ENABLED
  GITHUB_SYNC_ENABLED
  RELEASE_APPROVAL_VERIFY_ENABLED
)

RELEASE_ENV_FILE=""
APPROVAL_REF=""
MANUAL_APPROVAL=0
DRY_RUN=0
SKIP_PUBLIC_SMOKE=0

API_IMAGE=""
WEB_IMAGE=""
GATE_ORG=""
GATE_PROJECT=""
MANIFEST_DIGEST=""
TARGET_SHA=""
PIPELINE_RUN_ID=""
GATE_MODE=""
GATE_SUMMARY=""
SMOKE_API_URL=""
SMOKE_WEB_URL=""
PUBLIC_URL=""
BACKUP_DIR=""
PGHOST=""
PGUSER=""
PGDATABASE=""
PGPASSFILE_PATH=""
APP_ENV_FILE=""
declare -a HEALTH_URL_LIST=()

die() { echo "ERROR: $*" >&2; exit 2; }
usage() { sed -n '2,16p' "$0"; }

validate_url() {
  local name="$1" val="$2" re="$3"
  [[ "$val" != *$'\n'* && "$val" != *$'\r'* ]] || die "invalid $name"
  [[ "$val" =~ $re ]] || die "invalid $name (expected scheme://host[:port]): $val"
  local host="${BASH_REMATCH[1]}"
  local port="${BASH_REMATCH[4]:-}"
  [[ "$host" != *..* ]] || die "invalid host in $name: $val"
  if [ -n "$port" ]; then
    [ "$port" -ge 1 ] && [ "$port" -le 65535 ] || die "invalid port in $name: $val"
  fi
}

resolve_script() {
  local name="$1"
  local found=""
  if found="$(command -v "$name" 2>/dev/null)"; then
    printf '%s' "$found"
    return 0
  fi
  if [ -f "$DEPLOY_DIR/$name" ]; then
    printf '%s' "$DEPLOY_DIR/$name"
    return 0
  fi
  if [ -f "$SCRIPT_DIR/$name" ]; then
    printf '%s' "$SCRIPT_DIR/$name"
    return 0
  fi
  return 1
}

run_script() {
  local script_path="$1"
  shift
  if [ -x "$script_path" ]; then
    "$script_path" "$@"
  else
    bash "$script_path" "$@"
  fi
}

is_known_flag() {
  local candidate="$1" f
  for f in "${FEATURE_FLAGS[@]}"; do
    [ "$f" = "$candidate" ] && return 0
  done
  return 1
}

parse_pending_migrations() {
  local output="$1"
  local status_line="" inner="" item=""
  status_line="$(printf '%s\n' "$output" | grep -F '"pending":[' | tail -n 1 || true)"
  [ -n "$status_line" ] || return 1
  inner="$(printf '%s' "$status_line" | sed -nE 's/.*"pending":\[([^]]*)\].*/\1/p')"
  PENDING_LIST=()
  [ -n "$inner" ] || return 0
  local IFS=','
  read -r -a raw_items <<< "$inner"
  for item in "${raw_items[@]}"; do
    item="${item#\"}"
    item="${item%\"}"
    item="$(printf '%s' "$item" | tr -d '[:space:]')"
    if [ -n "$item" ]; then
      [[ "$item" =~ ^[0-9]{4}_[a-z0-9_]+$ ]] || return 1
      PENDING_LIST+=("$item")
    fi
  done
  return 0
}

parse_release_env() {
  local file="$1"
  [ -f "$file" ] && [ ! -L "$file" ] || die "release-env must be an existing regular file (not a symlink): $file"

  local stat_info owner_uid mode perm_bits
  stat_info="$(stat -c '%u:%a' "$file")" || die "failed to stat release-env: $file"
  owner_uid="${stat_info%%:*}"
  mode="${stat_info#*:}"
  [ "$owner_uid" = "0" ] || die "release-env must be owned by root (uid=0, got uid=$owner_uid)"
  [[ "$mode" =~ ^[0-7]{3,4}$ ]] || die "unexpected permission mode for release-env: $mode"
  perm_bits=$((8#$mode))
  (( (perm_bits & 022) == 0 )) || die "release-env must not be group/other writable (mode=$mode)"

  local -A seen=()
  local line key raw_val val u
  while IFS= read -r line || [ -n "$line" ]; do
    [[ "$line" != *$'\r'* ]] || die "CRLF line endings are not allowed in release-env"
    [[ "$line" =~ ^[A-Z_]+=.*$ ]] || die "invalid line in release-env (must match ^[A-Z_]+=.*$)"
    key="${line%%=*}"
    raw_val="${line#*=}"

    [ -z "${seen[$key]+x}" ] || die "duplicate key in release-env: $key"
    seen[$key]=1

    val="$raw_val"
    if [[ "$val" == \"*\" && "${#val}" -ge 2 ]]; then
      val="${val#\"}"
      val="${val%\"}"
    fi

    case "$key" in
      API_IMAGE)
        [[ "$val" =~ $IMAGE_RE ]] && [[ "$val" =~ $API_IMAGE_RE ]] || die "invalid API_IMAGE (digest required, tags refused): $val"
        API_IMAGE="$val"
        ;;
      WEB_IMAGE)
        [[ "$val" =~ $IMAGE_RE ]] && [[ "$val" =~ $WEB_IMAGE_RE ]] || die "invalid WEB_IMAGE (digest required, tags refused): $val"
        WEB_IMAGE="$val"
        ;;
      HEALTH_URLS)
        [[ "$val" != *\"* && "$val" != *\'* ]] || die "invalid HEALTH_URLS"
        local -a parsed_urls=()
        IFS=' ' read -r -a parsed_urls <<< "$val"
        [ "${#parsed_urls[@]}" -ge 1 ] || die "HEALTH_URLS must contain at least one URL"
        for u in "${parsed_urls[@]}"; do
          [[ "$u" =~ $HEALTH_RE ]] || die "invalid URL in HEALTH_URLS: $u"
        done
        HEALTH_URL_LIST=("${parsed_urls[@]}")
        ;;
      SMOKE_API_URL)
        validate_url "SMOKE_API_URL" "$val" "$URL_RE"
        SMOKE_API_URL="$val"
        ;;
      SMOKE_WEB_URL)
        validate_url "SMOKE_WEB_URL" "$val" "$URL_RE"
        SMOKE_WEB_URL="$val"
        ;;
      PUBLIC_URL)
        if [ -n "$val" ]; then
          validate_url "PUBLIC_URL" "$val" "$HTTPS_URL_RE"
        fi
        PUBLIC_URL="$val"
        ;;
      BACKUP_DIR)
        [[ "$val" =~ $ABS_PATH_RE && "$val" != *..* ]] || die "invalid BACKUP_DIR: $val"
        BACKUP_DIR="$val"
        ;;
      PGHOST)
        [[ "$val" =~ $PGHOST_RE && "$val" != *..* ]] || die "invalid PGHOST: $val"
        PGHOST="$val"
        ;;
      PGUSER)
        [[ "$val" =~ $PGIDENT_RE ]] || die "invalid PGUSER: $val"
        PGUSER="$val"
        ;;
      PGDATABASE)
        [[ "$val" =~ $PGIDENT_RE ]] || die "invalid PGDATABASE: $val"
        PGDATABASE="$val"
        ;;
      PGPASSFILE)
        # Path only: release.sh never opens it; backup.sh/pg_dump read it. Needed because sudo resets HOME,
        # so the operator's ~/.pgpass is not found when release.sh runs as root.
        [[ "$val" =~ $ABS_PATH_RE && "$val" != *..* ]] || die "invalid PGPASSFILE: $val"
        PGPASSFILE_PATH="$val"
        ;;
      APP_ENV_FILE)
        [[ "$val" =~ $ABS_PATH_RE && "$val" != *..* ]] || die "invalid APP_ENV_FILE: $val"
        APP_ENV_FILE="$val"
        ;;
      GATE_ORG)
        [[ "$val" =~ $SLUG_RE ]] || die "invalid GATE_ORG: $val"
        GATE_ORG="$val"
        ;;
      GATE_PROJECT)
        [[ "$val" =~ $SLUG_RE ]] || die "invalid GATE_PROJECT: $val"
        GATE_PROJECT="$val"
        ;;
      MANIFEST_DIGEST)
        [[ "$val" =~ $DIGEST_RE ]] || die "invalid MANIFEST_DIGEST: $val"
        MANIFEST_DIGEST="$val"
        ;;
      TARGET_SHA)
        [[ "$val" =~ $SHA40_RE ]] || die "invalid TARGET_SHA: $val"
        TARGET_SHA="$val"
        ;;
      PIPELINE_RUN_ID)
        [[ "$val" =~ $RUN_ID_RE ]] || die "invalid PIPELINE_RUN_ID: $val"
        PIPELINE_RUN_ID="$val"
        ;;
      *)
        die "unknown key in release-env (not in allowlist): $key"
        ;;
    esac
  done < "$file"

  local gate_count=0
  [ -n "$GATE_ORG" ] && gate_count=$((gate_count + 1))
  [ -n "$GATE_PROJECT" ] && gate_count=$((gate_count + 1))
  [ -n "$MANIFEST_DIGEST" ] && gate_count=$((gate_count + 1))
  [ -n "$TARGET_SHA" ] && gate_count=$((gate_count + 1))
  [ -n "$PIPELINE_RUN_ID" ] && gate_count=$((gate_count + 1))

  if [ "$gate_count" -gt 0 ] && [ "$gate_count" -lt 5 ]; then
    die "partial gate configuration: all 5 keys (GATE_ORG, GATE_PROJECT, MANIFEST_DIGEST, TARGET_SHA, PIPELINE_RUN_ID) are required together"
  fi
  if [ "$gate_count" -eq 5 ] && [ "$MANUAL_APPROVAL" -eq 1 ]; then
    die "--manual-approval cannot be used when gate keys are configured"
  fi
  if [ "$gate_count" -eq 0 ] && [ "$MANUAL_APPROVAL" -eq 0 ]; then
    die "gate keys missing in release-env (require GATE_ORG, GATE_PROJECT, MANIFEST_DIGEST, TARGET_SHA, PIPELINE_RUN_ID, or pass --manual-approval)"
  fi
  if [ "$gate_count" -eq 5 ]; then
    GATE_MODE="gate"
  else
    GATE_MODE="manual"
  fi

  [ -n "$API_IMAGE" ] || die "API_IMAGE is required in release-env"
  [ -n "$WEB_IMAGE" ] || die "WEB_IMAGE is required in release-env"
  [ "${#HEALTH_URL_LIST[@]}" -ge 1 ] || die "HEALTH_URLS is required in release-env"
  [ -n "$PGHOST" ] || die "PGHOST is required in release-env"
  [ -n "$PGUSER" ] || die "PGUSER is required in release-env"
  [ -n "$PGDATABASE" ] || die "PGDATABASE is required in release-env"

  BACKUP_DIR="${BACKUP_DIR:-/var/backups/aidevteam}"
  APP_ENV_FILE="${APP_ENV_FILE:-/etc/aidevteam/app.env}"
  SMOKE_API_URL="${SMOKE_API_URL:-http://127.0.0.1:3001}"
  SMOKE_WEB_URL="${SMOKE_WEB_URL:-http://127.0.0.1:3301}"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --release-env)       [ $# -ge 2 ] || die "--release-env needs a value"; RELEASE_ENV_FILE="$2"; shift 2 ;;
    --approval-ref)      [ $# -ge 2 ] || die "--approval-ref needs a value"; APPROVAL_REF="$2"; shift 2 ;;
    --manual-approval)   MANUAL_APPROVAL=1; shift ;;
    --dry-run)           DRY_RUN=1; shift ;;
    --skip-public-smoke) SKIP_PUBLIC_SMOKE=1; shift ;;
    -h|--help)           usage; exit 0 ;;
    *)                   die "unknown argument: $1" ;;
  esac
done

[ -n "$RELEASE_ENV_FILE" ] || die "--release-env is required"
[ -n "$APPROVAL_REF" ] || die "--approval-ref is required"
[[ "$APPROVAL_REF" =~ $APPROVAL_RE ]] || die "--approval-ref must be a GitHub PR comment URL (.../pull/N#issuecomment-N)"

parse_release_env "$RELEASE_ENV_FILE"

# ---------- Step 1: Preflight ----------
echo "==> [1/8] Preflight"
[[ "$API_IMAGE" =~ $IMAGE_RE && "$API_IMAGE" =~ $API_IMAGE_RE ]] || die "invalid API_IMAGE"
[[ "$WEB_IMAGE" =~ $IMAGE_RE && "$WEB_IMAGE" =~ $WEB_IMAGE_RE ]] || die "invalid WEB_IMAGE"
[[ "$APPROVAL_REF" =~ $APPROVAL_RE ]] || die "invalid --approval-ref"

[[ "$PROJECT" =~ ^[a-z0-9][a-z0-9_-]{0,62}$ ]] || die "invalid COMPOSE_PROJECT: $PROJECT"
if [ "$DEPLOY_DIR" = "$DEFAULT_DEPLOY_DIR" ]; then
  [ "$PROJECT" = "$DEFAULT_PROJECT" ] || die "DEPLOY_DIR must be set to the stack's own directory when COMPOSE_PROJECT is not '$DEFAULT_PROJECT'"
else
  [ -n "${COMPOSE_PROJECT:-}" ] || die "COMPOSE_PROJECT must be set when DEPLOY_DIR is not $DEFAULT_DEPLOY_DIR"
  [ "$PROJECT" != "$DEFAULT_PROJECT" ] || die "COMPOSE_PROJECT must differ from the production project '$DEFAULT_PROJECT' when DEPLOY_DIR is not $DEFAULT_DEPLOY_DIR"
fi
if [ -f "$PROJECT_FILE" ]; then
  recorded="$(head -n 1 "$PROJECT_FILE")"
  [ "$recorded" = "$PROJECT" ] || die "$DEPLOY_DIR belongs to compose project '$recorded', not '$PROJECT'"
fi

DEPLOY_CMD="$(resolve_script deploy.sh)" || die "deploy.sh not found"
if [ "$GATE_MODE" = "gate" ] || [ "$DRY_RUN" -eq 0 ]; then
  command -v docker >/dev/null || die "docker not found"
  [ -f "$APP_ENV_FILE" ] || die "app env file not found: $APP_ENV_FILE"
fi
if [ "$DRY_RUN" -eq 0 ]; then
  BACKUP_CMD="$(resolve_script backup.sh)" || die "backup.sh not found"
  SMOKE_CMD="$(resolve_script smoke.sh)" || die "smoke.sh not found"
  command -v flock >/dev/null || die "flock not found"
  mkdir -p "$DEPLOY_DIR"
  exec 9>"$LOCK_FILE"
  flock -n 9 || die "another release is running"
fi
echo "Preflight OK (project=$PROJECT, deploy_dir=$DEPLOY_DIR)"

# ---------- Step 2: Pull ----------
echo "==> [2/8] Pull"
if [ "$DRY_RUN" -eq 1 ]; then
  echo "DRY-RUN: skip docker pull $API_IMAGE"
  echo "DRY-RUN: skip docker pull $WEB_IMAGE"
else
  docker pull "$API_IMAGE" || die "docker pull failed for $API_IMAGE"
  docker pull "$WEB_IMAGE" || die "docker pull failed for $WEB_IMAGE"
  echo "Pull OK"
fi

# ---------- Step 2b: Deploy gate ----------
echo "==> [2b] Deploy gate"
if [ "$GATE_MODE" = "manual" ]; then
  echo "MANUAL APPROVAL MODE: gate not run (policy phase 1)"
  GATE_SUMMARY="manual"
else
  gate_rc=0
  gate_out="$(
    docker run --rm --network host --env-file "$APP_ENV_FILE" "$API_IMAGE" \
      node node_modules/@aidevteam/db/dist/admin-cli.js release gate \
      "$GATE_ORG" "$GATE_PROJECT" "$MANIFEST_DIGEST" "$TARGET_SHA" "$PIPELINE_RUN_ID" "$API_IMAGE" "$WEB_IMAGE" \
      2>&1
  )" || gate_rc=$?
  printf '%s\n' "$gate_out"
  [ "$gate_rc" -eq 0 ] || die "deploy gate failed (exit=$gate_rc)"

  gate_receipt=""
  if [[ "$gate_out" =~ gate=pass[[:space:]]+receipt=([0-9a-f-]{36})([[:space:]]|$) ]]; then
    gate_receipt="${BASH_REMATCH[1]}"
  elif [[ "$gate_out" =~ gate=pass[[:space:]]+receipt=([^[:space:]]+) ]]; then
    gate_receipt="${BASH_REMATCH[1]}"
  fi
  [ -n "$gate_receipt" ] || die "deploy gate did not return a valid receipt"
  GATE_SUMMARY="pass receipt=$gate_receipt"
fi

# ---------- Step 3: Feature flags check ----------
echo "==> [3/8] Feature flags"
echo "Feature flags checked: ${FEATURE_FLAGS[*]}"
flags_csv="$(IFS=,; printf '%s' "${FEATURE_FLAGS[*]}")"
node_flag_script="for (const k of '${flags_csv}'.split(',')) { if (process.env[k] === 'true') console.log(k); }"

if [ "$DRY_RUN" -eq 1 ]; then
  printf 'DRY-RUN:'
  printf ' %q' docker run --rm --env-file "$APP_ENV_FILE" "$API_IMAGE" node -e "$node_flag_script"
  echo
else
  raw_flag_out="$(docker run --rm --env-file "$APP_ENV_FILE" "$API_IMAGE" node -e "$node_flag_script")" || die "feature flag check failed"
  declare -a enabled_flags=()
  while IFS= read -r flag_line; do
    flag_line="$(printf '%s' "$flag_line" | tr -d '[:space:]')"
    [ -n "$flag_line" ] || continue
    if is_known_flag "$flag_line"; then
      enabled_flags+=("$flag_line")
    fi
  done <<< "$raw_flag_out"

  if [ "${#enabled_flags[@]}" -gt 0 ]; then
    echo "Enabled feature flags: ${enabled_flags[*]}"
    [ -t 0 ] || die "feature flags enabled (${enabled_flags[*]}); stdin is not a TTY for 'yes' confirmation"
    printf "Confirm release with enabled feature flags? Type 'yes' to continue: "
    read -r confirm_answer
    [ "$confirm_answer" = "yes" ] || die "release aborted by operator"
  else
    echo "Enabled feature flags: none"
  fi
fi

# ---------- Step 4: Backup ----------
echo "==> [4/8] Backup"
BACKUP_FILE=""
BACKUP_SHA256=""
if [ "$DRY_RUN" -eq 1 ]; then
  echo "DRY-RUN: skip backup.sh"
else
  backup_rc=0
  backup_out="$(
    if [ -n "$PGPASSFILE_PATH" ]; then export PGPASSFILE="$PGPASSFILE_PATH"; fi
    PGHOST="$PGHOST" PGUSER="$PGUSER" PGDATABASE="$PGDATABASE" BACKUP_DIR="$BACKUP_DIR" run_script "$BACKUP_CMD" 2>&1
  )" || backup_rc=$?
  printf '%s\n' "$backup_out"
  [ "$backup_rc" -eq 0 ] || die "backup.sh failed (exit=$backup_rc)"

  if [[ "$backup_out" =~ file=([^[:space:]]+) ]]; then
    BACKUP_FILE="${BASH_REMATCH[1]}"
  fi
  if [[ "$backup_out" =~ sha256=([0-9a-f]{64}) ]]; then
    BACKUP_SHA256="${BASH_REMATCH[1]}"
  fi
  if [ -n "$BACKUP_FILE" ] && [ -z "$BACKUP_SHA256" ] && [ -f "$BACKUP_DIR/$BACKUP_FILE.sha256" ]; then
    BACKUP_SHA256="$(awk 'NR==1 {print $1}' "$BACKUP_DIR/$BACKUP_FILE.sha256")"
  fi
  [ -n "$BACKUP_FILE" ] && [ -n "$BACKUP_SHA256" ] || die "could not extract backup file and sha256 from backup.sh output"
  echo "Backup OK: file=$BACKUP_FILE sha256=$BACKUP_SHA256"
fi

# ---------- Step 5: Migrate ----------
echo "==> [5/8] Migrate"
MIGRATIONS_RUN="none"
declare -a PENDING_LIST=()
if [ "$DRY_RUN" -eq 1 ]; then
  echo "DRY-RUN: skip migrate status/up"
else
  status_rc=0
  status_out="$(docker run --rm --network host --env-file "$APP_ENV_FILE" "$API_IMAGE" node node_modules/@aidevteam/db/dist/cli.js status 2>&1)" || status_rc=$?
  printf '%s\n' "$status_out"
  [ "$status_rc" -eq 0 ] || die "migrate status failed (exit=$status_rc)"

  parse_pending_migrations "$status_out" || die "could not parse migrate status output"
  if [ "${#PENDING_LIST[@]}" -eq 0 ]; then
    echo "Pending migrations: none"
    MIGRATIONS_RUN="none (0 pending)"
  else
    declare -a applied_migrations=("${PENDING_LIST[@]}")
    echo "Pending migrations (${#applied_migrations[@]}): ${applied_migrations[*]}"

    up_rc=0
    up_out="$(docker run --rm --network host --env-file "$APP_ENV_FILE" "$API_IMAGE" node node_modules/@aidevteam/db/dist/cli.js up 2>&1)" || up_rc=$?
    printf '%s\n' "$up_out"
    [ "$up_rc" -eq 0 ] || die "migrate up failed (exit=$up_rc)"

    after_rc=0
    after_out="$(docker run --rm --network host --env-file "$APP_ENV_FILE" "$API_IMAGE" node node_modules/@aidevteam/db/dist/cli.js status 2>&1)" || after_rc=$?
    printf '%s\n' "$after_out"
    [ "$after_rc" -eq 0 ] || die "post-migrate status failed (exit=$after_rc)"

    parse_pending_migrations "$after_out" || die "could not parse post-migrate status output"
    if [ "${#PENDING_LIST[@]}" -ne 0 ]; then
      die "migrations still pending after up (${PENDING_LIST[*]}); aborting before deploy"
    fi
    MIGRATIONS_RUN="${applied_migrations[*]}"
    echo "Migrate OK (0 pending)"
  fi
fi

# ---------- Step 6: Deploy ----------
echo "==> [6/8] Deploy"
declare -a deploy_args=(
  --image "api=$API_IMAGE"
  --image "web=$WEB_IMAGE"
  --approval-ref "$APPROVAL_REF"
)
for u in "${HEALTH_URL_LIST[@]}"; do
  deploy_args+=(--health-url "$u")
done

if [ "$DRY_RUN" -eq 1 ]; then
  run_script "$DEPLOY_CMD" "${deploy_args[@]}" --dry-run
  echo "==> [7/8] Smoke"
  echo "DRY-RUN: skip smoke.sh"
  echo "==> [8/8] Summary"
  echo "gate: $GATE_SUMMARY"
  echo "DRY-RUN complete (no pull, backup, migrate, or deploy performed)."
  exit 0
fi

deploy_rc=0
DEPLOY_DIR="$DEPLOY_DIR" COMPOSE_PROJECT="$PROJECT" run_script "$DEPLOY_CMD" "${deploy_args[@]}" || deploy_rc=$?
if [ "$deploy_rc" -ne 0 ]; then
  echo "ERROR: deploy.sh failed (exit=$deploy_rc). deploy.sh handles automatic container rollback on health failure." >&2
  echo "Data rollback guidance: DO NOT run migrate down." >&2
  echo "If data must be restored, create an empty target DB and run:" >&2
  echo "  $DEPLOY_DIR/restore.sh --file $BACKUP_DIR/$BACKUP_FILE --target-db <empty_db> --yes" >&2
  exit "$deploy_rc"
fi
echo "Deploy OK"

# ---------- Step 7: Smoke ----------
echo "==> [7/8] Smoke"
declare -a smoke_args=(
  --api-url "$SMOKE_API_URL"
  --web-url "$SMOKE_WEB_URL"
)
if [ "$SKIP_PUBLIC_SMOKE" -eq 0 ] && [ -n "$PUBLIC_URL" ]; then
  smoke_args+=(--public-url "$PUBLIC_URL")
fi

smoke_rc=0
smoke_out="$(run_script "$SMOKE_CMD" "${smoke_args[@]}" 2>&1)" || smoke_rc=$?
printf '%s\n' "$smoke_out"
if [ "$smoke_rc" -ne 0 ]; then
  echo "ERROR: smoke.sh failed (exit=$smoke_rc). No automatic rollback performed." >&2
  echo "Rollback command (containers only; DO NOT run migrate down):" >&2
  echo "  $DEPLOY_CMD --rollback --health-url ${HEALTH_URL_LIST[0]}" >&2
  echo "If data must be restored, run restore.sh --file $BACKUP_DIR/$BACKUP_FILE --target-db <empty_db> --yes" >&2
  exit "$smoke_rc"
fi
SMOKE_RESULT="PASS"
if [ "$SKIP_PUBLIC_SMOKE" -eq 1 ]; then
  SMOKE_RESULT="PASS (public smoke skipped)"
elif [ -z "$PUBLIC_URL" ]; then
  SMOKE_RESULT="PASS (no public URL configured)"
fi

# ---------- Step 8: Summary ----------
echo "==> [8/8] Summary"
deploy_log_last="(no deploy.log)"
if [ -f "$LOG_FILE" ]; then
  deploy_log_last="$(tail -n 1 "$LOG_FILE")"
fi

cat <<EOF
--- RELEASE SUMMARY (paste to Claude) ---
timestamp_utc: $(date -u +%Y-%m-%dT%H:%M:%SZ)
api_image: $API_IMAGE
web_image: $WEB_IMAGE
approval_ref: $APPROVAL_REF
gate: $GATE_SUMMARY
backup_file: $BACKUP_FILE
backup_sha256: $BACKUP_SHA256
migrations_run: $MIGRATIONS_RUN
deploy_log_last: $deploy_log_last
smoke_result: $SMOKE_RESULT
--- END RELEASE SUMMARY ---
EOF
