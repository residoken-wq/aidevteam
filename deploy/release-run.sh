#!/usr/bin/env bash
# release-run.sh — step 3 of the 3-step production release (OPS-15), run BY A HUMAN OPERATOR on the VPS.
#
# Reads the state written by release-prepare.sh, runs release.sh (which asks the operator to type `yes`),
# then runs the post-deploy checks. It never rolls back by itself: the Owner decides.
#
# Usage (as the operator user, NOT with sudo, in a real terminal; the script calls sudo itself):
#   release-run.sh --version X.Y.Z --approval-ref https://github.com/<owner>/<repo>/pull/<N>#issuecomment-<ID>
#
# Run only after Claude/the operator has verified the Owner's `/approve-production <digest>` comment
# (author ID, digest, not edited, within the policy TTL).
#
# Exit codes: 0 released and every post-deploy check OK; 1 stopped or a post-deploy check failed; 2 bad arguments.

set -uo pipefail
umask 077

DEPLOY_DIR="${DEPLOY_DIR:-/opt/aidevteam}"
STATE_DIR="${RELEASE_STATE_DIR:-/var/lib/aidevteam/release-state}"
API_URL="${RELEASE_API_URL:-http://127.0.0.1:3001}"
EXPECTED_SERVICES="${RELEASE_EXPECTED_SERVICES:-api notifier web worker}"
HEARTBEAT_TRIES="${RELEASE_HEARTBEAT_TRIES:-18}"
HEARTBEAT_SLEEP="${RELEASE_HEARTBEAT_SLEEP:-10}"
RECEIPT_TRIES="${RELEASE_RECEIPT_TRIES:-12}"
RECEIPT_SLEEP="${RELEASE_RECEIPT_SLEEP:-10}"
EARLY_SECONDS=900

APPROVAL_RE='^https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/pull/[0-9]+#issuecomment-[0-9]+$'
VERSION_RE='^[0-9]+\.[0-9]+\.[0-9]+$'
API_IMAGE_RE='^ghcr\.io/[a-z0-9][a-z0-9-]*/aidevteam-api@sha256:[0-9a-f]{64}$'
WEB_IMAGE_RE='^ghcr\.io/[a-z0-9][a-z0-9-]*/aidevteam-web@sha256:[0-9a-f]{64}$'
ABS_PATH_RE='^/[A-Za-z0-9._/-]+$'
PGHOST_RE='^[A-Za-z0-9]([A-Za-z0-9._:-]*[A-Za-z0-9])?$'
PGIDENT_RE='^[A-Za-z_][A-Za-z0-9_-]{0,62}$'

FAILS=0
ok() { echo "OK   $*"; }
bad() { echo "FAIL $*"; FAILS=$((FAILS + 1)); }
stop() { echo "STOP $*" >&2; exit 1; }

VERSION="" APPROVAL_REF=""
while [ $# -gt 0 ]; do
  case "$1" in
    --version)      VERSION="${2:-}"; shift 2 ;;
    --approval-ref) APPROVAL_REF="${2:-}"; shift 2 ;;
    -h|--help)      sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
[[ "$VERSION" =~ $VERSION_RE ]] || { echo "invalid argument: --version X.Y.Z" >&2; exit 2; }
[[ "$APPROVAL_REF" =~ $APPROVAL_RE ]] || { echo "invalid argument: --approval-ref must be a GitHub PR comment URL" >&2; exit 2; }

[ "$(id -u)" != 0 ] || stop "run as the operator user, not with sudo (the script calls sudo itself)"
# release.sh asks the operator to type `yes`; a pipe or cron job cannot answer it.
[ -t 0 ] || [ "${RELEASE_RUN_ALLOW_NO_TTY:-0}" = 1 ] || stop "run in a real terminal (release.sh asks for 'yes')"
sudo -v || stop "sudo is required"

# ---------- read state (strict KEY=VALUE, never sourced) ----------
STATE_FILE="$STATE_DIR/$VERSION.state"
RAW="$(sudo cat "$STATE_FILE" 2>/dev/null)" || stop "state $STATE_FILE not found: run release-prepare.sh first"
declare -A S=()
while IFS= read -r line; do
  [ -n "$line" ] || continue
  [[ "$line" =~ ^([A-Z0-9_]+)=(.*)$ ]] || stop "invalid line in state file"
  case "${BASH_REMATCH[1]}" in
    VERSION|MANIFEST_DIGEST|MANIFEST_FILE|MANIFEST_SHA256|RELEASE_SH_SHA256|TARGET_SHA|API_IMAGE|WEB_IMAGE|RELEASE_ENV|EXPECTED_FLAGS|EXPECTED_MIGRATION|NOT_BEFORE|REMOTE_WORKERS|APPROVAL_MODE|PUBLIC_SMOKE|PREPARED_AT)
      S[${BASH_REMATCH[1]}]="${BASH_REMATCH[2]}" ;;
    *) stop "unknown key in state file: ${BASH_REMATCH[1]}" ;;
  esac
done <<< "$RAW"
[ "${S[VERSION]:-}" = "$VERSION" ] || stop "state file is for another version"
[[ "${S[API_IMAGE]:-}" =~ $API_IMAGE_RE && "${S[WEB_IMAGE]:-}" =~ $WEB_IMAGE_RE ]] || stop "invalid images in state file"
for k in MANIFEST_DIGEST MANIFEST_FILE MANIFEST_SHA256 RELEASE_SH_SHA256 RELEASE_ENV EXPECTED_MIGRATION NOT_BEFORE REMOTE_WORKERS APPROVAL_MODE PUBLIC_SMOKE; do
  [ -n "${S[$k]:-}" ] || stop "missing $k in state file: rerun release-prepare.sh"
done
[[ "${S[MANIFEST_DIGEST]}" =~ ^sha256:[0-9a-f]{64}$ ]] || stop "invalid MANIFEST_DIGEST in state file"
RELEASE_ARGS=(--release-env "${S[RELEASE_ENV]}" --approval-ref "$APPROVAL_REF" --manifest "${S[MANIFEST_FILE]}")
case "${S[APPROVAL_MODE]}" in
  gate) ;;
  manual) RELEASE_ARGS+=(--manual-approval) ;;
  *) stop "invalid APPROVAL_MODE in state file" ;;
esac
case "${S[PUBLIC_SMOKE]}" in
  required) ;;
  skipped) RELEASE_ARGS+=(--skip-public-smoke) ;;
  *) stop "invalid PUBLIC_SMOKE in state file" ;;
esac
[[ "${S[RELEASE_ENV]}" =~ $ABS_PATH_RE && "${S[RELEASE_ENV]}" != *..* ]] || stop "invalid RELEASE_ENV in state file"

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
pg_load "${S[RELEASE_ENV]}" || stop "${S[RELEASE_ENV]} needs valid PGHOST, PGUSER, PGDATABASE (and PGPASSFILE)"

# ---------- time window ----------
nb="$(TZ=Asia/Ho_Chi_Minh date -d "${S[NOT_BEFORE]}" +%s 2>/dev/null)" || stop "invalid NOT_BEFORE in state file"
now="$(date +%s)"
[ "$now" -ge $((nb - EARLY_SECONDS)) ] || stop "too early: release window ${S[NOT_BEFORE]} (Asia/Ho_Chi_Minh), deploy allowed from 15 minutes before"

# ---------- integrity: files are still the prepared ones ----------
got="$(sha256sum "${S[MANIFEST_FILE]}" 2>/dev/null | cut -d' ' -f1)"
[ "$got" = "${S[MANIFEST_SHA256]}" ] || stop "manifest ${S[MANIFEST_FILE]} missing or changed since step 1: rerun release-prepare.sh"
got="$(sudo sha256sum "$DEPLOY_DIR/release.sh" 2>/dev/null | cut -d' ' -f1)"
[ "$got" = "${S[RELEASE_SH_SHA256]}" ] || stop "$DEPLOY_DIR/release.sh changed since step 1: rerun release-prepare.sh"
ok "state ${S[VERSION]} digest ${S[MANIFEST_DIGEST]}"

# ---------- C0: long transactions ----------
# Migrations wait for an open transaction (a pg_dump, a forgotten psql) and every write then queues behind them.
# A role that is not superuser only sees its own sessions here.
LONG_TX="$(q "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND xact_start < now() - interval '5 seconds';")" \
  || stop "C0 psql failed"
[[ "$LONG_TX" =~ ^[0-9]+$ ]] || stop "C0 unexpected pg_stat_activity output"
[ "$LONG_TX" -eq 0 ] || stop "C0 $LONG_TX transaction(s) open for more than 5 seconds (a backup?). Nothing was changed: wait for them to end, then run step 3 again"
ok "C0 no long transaction"

# ---------- C0b: the app has verified this very comment ----------
if [ "${S[APPROVAL_MODE]}" = gate ]; then
  COMMENT_ID="${APPROVAL_REF##*-}" # digits only, see APPROVAL_RE
  echo "== C0b approval receipt (up to $((RECEIPT_TRIES * RECEIPT_SLEEP))s)"
  for _ in $(seq 1 "$RECEIPT_TRIES"); do
    N="$(q "SELECT count(*) FROM release_approvals WHERE source_comment_id = $COMMENT_ID AND environment = 'production' AND decision = 'approved' AND release_manifest_digest = '${S[MANIFEST_DIGEST]}';")" || stop "C0b psql failed"
    [ "$N" = 0 ] || break
    SEEN="$(q "SELECT state || ':' || coalesce(reason, '') FROM release_approval_verifications WHERE comment_id = $COMMENT_ID;")" || stop "C0b psql failed"
    case "$SEEN" in
      rejected:*|failed:*) stop "C0b the app did not accept comment $COMMENT_ID ($SEEN). Nothing was changed" ;;
    esac
    sleep "$RECEIPT_SLEEP"
  done
  [ "$N" = 1 ] || stop "C0b no receipt for comment $COMMENT_ID (verification: ${SEEN:-comment not received}). Nothing was changed: check the webhook and worker (docs/operations/GATE_ENABLEMENT.md), then run step 3 again"
  ok "C0b receipt recorded for comment $COMMENT_ID"
fi

# ---------- C1: release ----------
START="$(date +%s)"
echo "== C1 release.sh (step 3/8 lists enabled flags; type yes only if they are: ${S[EXPECTED_FLAGS]:-none})"
sudo "$DEPLOY_DIR/release.sh" "${RELEASE_ARGS[@]}"
RC=$?
EV="$(sudo sh -c 'ls -1d "$1"/evidence/*/ 2>/dev/null | tail -n 1' sh "$DEPLOY_DIR")"
if [ "$RC" -ne 0 ]; then
  echo "release.sh exit $RC. Collecting evidence (read-only):"
  sudo "$DEPLOY_DIR/collect-evidence.sh" || true
  stop "C1 release.sh exit $RC. Steps 1-4: production unchanged. Step 5 (migrate): containers unchanged, but each migration commits on its own, so check the last row of schema_migrations. Step 6: deploy.sh already rolled back. Step 7: new release is running; the Owner decides on rollback (docs/operations/ROLLBACK_WITH_DB_RESTORE.md)."
fi

echo "== C2 evidence"
if [ -n "$EV" ] && sudo test -f "${EV}summary.txt"; then
  echo "     ${EV}summary.txt"
  SUMMARY="$(sudo cat "${EV}summary.txt")"
  printf '%s\n' "$SUMMARY"
  if [ "${S[APPROVAL_MODE]}" = gate ]; then
    if printf '%s\n' "$SUMMARY" | grep -qE '^gate: pass receipt='; then ok "C2 gate passed"; else bad "C2 summary has no gate receipt"; fi
    if printf '%s\n' "$SUMMARY" | grep -qE '^deployment_record: (recorded|already_recorded) id='; then
      ok "C2 deployment recorded"
    else
      bad "C2 deployment record not written: run only the retry command printed above, do not release again or roll back for this"
    fi
  fi
else
  bad "C2 summary.txt not found under $DEPLOY_DIR/evidence"
fi

dc() { sudo docker compose --project-name aidevteam --env-file "$DEPLOY_DIR/host.env" --env-file "$DEPLOY_DIR/release.env" -f "$DEPLOY_DIR/compose.yaml" "$@"; }
has_flag() { printf '%s\n' "${S[EXPECTED_FLAGS]}" | tr ',' '\n' | grep -qxF "$1"; }

# ---------- D1 ----------
echo "== D1 services, images, policy, worker"
want="$(printf '%s\n' $EXPECTED_SERVICES | sort | tr '\n' ' ')"
running="$(dc ps --status running --services 2>/dev/null | sort | tr '\n' ' ')"
if [ "$running" = "$want" ]; then ok "D1 running: $running"; else bad "D1 running: '$running' (expected '$want')"; fi
n="$(sudo grep -cxF -e "IMAGE_API=${S[API_IMAGE]}" -e "IMAGE_WEB=${S[WEB_IMAGE]}" "$DEPLOY_DIR/release.env" 2>/dev/null)"
if [ "$n" = 2 ]; then ok "D1 images are $VERSION"; else bad "D1 $DEPLOY_DIR/release.env does not point at the $VERSION images"; fi
api_cid="$(dc ps -q api 2>/dev/null | head -n 1)"
api_started=""
if [ -n "$api_cid" ]; then
  api_started="$(sudo docker inspect -f '{{.State.StartedAt}}' "$api_cid" 2>/dev/null | tr -d '[:space:]')"
fi
if [ -n "$api_started" ]; then
  api_logs="$(dc logs --since "$api_started" api 2>&1)"
else
  api_logs="$(dc logs api 2>&1)"
fi
policy="$(printf '%s\n' "$api_logs" | grep -o 'policy_loaded version=[0-9.]*' | tail -n 1)"
if [ -n "$policy" ]; then ok "D1 $policy"; else bad "D1 no policy_loaded line in api log"; fi
if printf '%s\n' $EXPECTED_SERVICES | grep -qxF worker; then
  wlog="$(dc logs --tail=50 worker 2>&1 | grep -E 'worker started|worker failed|invalid worker configuration' | tail -n 3)"
  if printf '%s\n' "$wlog" | grep -q 'worker started' && ! printf '%s\n' "$wlog" | grep -qE 'worker failed|invalid worker configuration'; then
    ok "D1 worker started"
  else
    bad "D1 worker: ${wlog:-no start line}"
  fi
fi

# ---------- D2 ----------
echo "== D2 api health + security headers"
headers="$(curl -sS -o /dev/null -D - "$API_URL/health/ready" 2>/dev/null)"
if printf '%s\n' "$headers" | head -n 1 | grep -q ' 200'; then ok "D2 health 200"; else bad "D2 health: $(printf '%s\n' "$headers" | head -n 1)"; fi
for h in x-content-type-options x-frame-options content-security-policy referrer-policy cross-origin-resource-policy; do
  printf '%s\n' "$headers" | grep -qi "^$h:" || bad "D2 missing header $h"
done

# ---------- D3 ----------
echo "== D3 feature-gated endpoints"
if ! has_flag SUPPORT_GATEWAY_ENABLED; then
  code="$(curl -sS -o /dev/null -w '%{http_code}' "$API_URL/support/embed/frame-policy" 2>/dev/null)"
  if [ "$code" = 404 ]; then ok "D3 support gateway off (404)"; else bad "D3 support gateway $code (expected 404)"; fi
fi
want_worker=404
if has_flag WORKER_API_ENABLED; then want_worker=401; fi
code="$(curl -sS -o /dev/null -w '%{http_code}' -X POST "$API_URL/worker-api/v1/instances" 2>/dev/null)"
if [ "$code" = "$want_worker" ]; then ok "D3 worker-api $code"; else bad "D3 worker-api $code (expected $want_worker)"; fi

# ---------- D5 ----------
echo "== D5 migration"
mig="$(q "SELECT version||'|'||name FROM schema_migrations ORDER BY version DESC LIMIT 1;" 2>/dev/null)"
if [ "$mig" = "${S[EXPECTED_MIGRATION]}" ]; then ok "D5 $mig"; else bad "D5 migration '$mig' (expected ${S[EXPECTED_MIGRATION]})"; fi

# ---------- D4 ----------
if [ "${S[REMOTE_WORKERS]}" -gt 0 ] 2>/dev/null; then
  echo "== D4 remote workers reconnect (up to $((HEARTBEAT_TRIES * HEARTBEAT_SLEEP))s)"
  hb=0
  for _ in $(seq 1 "$HEARTBEAT_TRIES"); do
    hb="$(q "SELECT count(*) FROM worker_instances WHERE last_heartbeat_at > to_timestamp($START);" 2>/dev/null)"
    if [ "${hb:-0}" -ge 1 ] 2>/dev/null; then break; fi
    sleep "$HEARTBEAT_SLEEP"
  done
  if [ "${hb:-0}" -ge 1 ] 2>/dev/null; then ok "D4 $hb remote worker(s) sent a heartbeat after deploy"; else bad "D4 no remote worker heartbeat after deploy"; fi
fi

echo
if [ "$FAILS" -eq 0 ]; then
  echo "STEP 3 DONE: $VERSION released, every post-deploy check OK. Next: UAT in the browser, then /approve-uat ${S[MANIFEST_DIGEST]} on the manifest PR."
  exit 0
fi
echo "STEP 3 DONE WITH $FAILS FAILED CHECK(S). No automatic rollback: the Owner decides (docs/operations/ROLLBACK_WITH_DB_RESTORE.md)."
exit 1
