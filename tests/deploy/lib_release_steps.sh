#!/usr/bin/env bash
# Shared fixtures for tests of deploy/release-prepare.sh and deploy/release-run.sh (OPS-15).
# Fakes sudo, id, install, stat, git, docker, psql, curl and date on PATH. No network, docker or database.
# All data is synthetic (example-org images, fake digests).

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
REAL_DATE="$(command -v date)"

BIN="$TMP/bin"; OPT="$TMP/opt"; ETC="$TMP/etc"; STATE="$TMP/state"; REPO="$TMP/repo"; SRC="$TMP/src"
mkdir -p "$BIN" "$OPT" "$ETC" "$STATE" "$REPO/deploy" "$REPO/docs/releases/9.9" "$REPO/policies"

VERSION=9.9.0
TARGET_SHA="$(printf 'c%.0s' {1..40})"
API="ghcr.io/example-org/aidevteam-api@sha256:$(printf 'a%.0s' {1..64})"
WEB="ghcr.io/example-org/aidevteam-web@sha256:$(printf 'b%.0s' {1..64})"
OLD_API="ghcr.io/example-org/aidevteam-api@sha256:$(printf 'd%.0s' {1..64})"
DIGEST="sha256:$(printf 'e%.0s' {1..64})"
APPROVAL="https://github.com/example-org/aidevteam/pull/12#issuecomment-1001"
SECRET_MARKER="FAKE_APP_ENV_SECRET_DO_NOT_LEAK_77777"
CALLS="$TMP/calls.log"
PG_LINES="$(printf 'PGHOST=192.168.250.40\nPGUSER=aidevteam\nPGDATABASE=aidevteam\nPGPASSFILE=/etc/aidevteam/fake.pgpass')"
: > "$CALLS"

cat > "$REPO/docs/releases/9.9/manifest.json" <<EOF
{
  "manifest_version": 1,
  "project_slug": "aidevteam",
  "release_version": "$VERSION",
  "kind": "release_train",
  "target_sha": "$TARGET_SHA",
  "images": [{"name": "api", "ref": "$API"}, {"name": "web", "ref": "$WEB"}],
  "pipeline_runs": [{"workflow": "build-image", "run_id": "7002"}, {"workflow": "ci", "run_id": "7001"}],
  "migrations": ["0047_fake_first", "0048_fake_table"]
}
EOF

# Fake release.sh shipped in the fake repo (and installed into OPT by release-prepare.sh).
cat > "$REPO/deploy/release.sh" <<'EOF'
#!/usr/bin/env bash
printf 'release.sh %s\n' "$*" >> "$FAKE_CALL_LOG"
dry=0; for a in "$@"; do [ "$a" = --dry-run ] && dry=1; done
echo "Preflight OK (project=aidevteam, deploy_dir=$DEPLOY_DIR)"
echo "Manifest OK (release_version=${FAKE_MANIFEST_VERSION}, target_sha=${FAKE_TARGET_SHA})"
manual=0; for a in "$@"; do [ "$a" = --manual-approval ] && manual=1; done
env_file="$2"
# Like the real script: gate keys and --manual-approval exclude each other.
keys="$(grep -cE '^(GATE_ORG|GATE_PROJECT|MANIFEST_DIGEST|TARGET_SHA|PIPELINE_RUN_ID)=' "$env_file")"
if [ "$manual" = 1 ]; then
  [ "$keys" = 0 ] || { echo "ERROR: --manual-approval cannot be used when gate keys are configured"; exit 2; }
  echo "MANUAL APPROVAL MODE: gate not run (policy phase 1)"; gate="gate: manual"
else
  [ "$keys" = 5 ] || { echo "ERROR: gate keys missing in release-env"; exit 2; }
  gate="gate: pass receipt=11111111-1111-4111-8111-111111111111"
fi
if [ "$dry" = 1 ]; then echo "==> [8/8] Summary"; exit "${FAKE_DRYRUN_RC:-0}"; fi
[ "${FAKE_RELEASE_RC:-0}" = 0 ] || exit "$FAKE_RELEASE_RC"
mkdir -p "$DEPLOY_DIR/evidence/20261220T070000Z"
printf 'result=OK\n%s\ndeployment_record: %s\n' "$gate" "${FAKE_RECORD:-recorded id=22222222-2222-4222-8222-222222222222}" \
  > "$DEPLOY_DIR/evidence/20261220T070000Z/summary.txt"
printf 'IMAGE_API=%s\nIMAGE_WEB=%s\n' "${FAKE_NEW_IMAGE_API}" "${FAKE_NEW_IMAGE_WEB}" > "$DEPLOY_DIR/release.env"
echo "==> [8/8] Summary"
EOF
for f in deploy.sh smoke.sh backup.sh restore.sh collect-evidence.sh; do
  printf '#!/usr/bin/env bash\nprintf "%s %%s\\n" "$*" >> "$FAKE_CALL_LOG"\n' "$f" > "$REPO/deploy/$f"
done
echo 'exit "${FAKE_SMOKE_RC:-0}"' >> "$REPO/deploy/smoke.sh"
echo "services: {}" > "$REPO/deploy/compose.yaml"
cp "$ROOT/deploy/release-prepare.sh" "$ROOT/deploy/release-run.sh" "$REPO/deploy/"
cp "$ROOT/policies/approval-policy.yaml" "$REPO/policies/approval-policy.yaml"
chmod +x "$REPO/deploy/"*.sh

# The VPS already runs the previous release: same deploy scripts, older release.sh.
for f in deploy.sh smoke.sh backup.sh restore.sh collect-evidence.sh compose.yaml; do cp "$REPO/deploy/$f" "$OPT/$f"; done
printf '#!/usr/bin/env bash\necho old release.sh\n' > "$OPT/release.sh"
chmod +x "$OPT/"*.sh
printf 'IMAGE_API=%s\nIMAGE_WEB=%s\n' "$OLD_API" "ghcr.io/example-org/aidevteam-web@sha256:$(printf 'f%.0s' {1..64})" > "$OPT/release.env"
printf 'API_IMAGE=%s\nWEB_IMAGE=%s\nHEALTH_URLS=http://127.0.0.1:3001/health/ready\n%s\n' "$OLD_API" "$OLD_API" "$PG_LINES" > "$ETC/release-9.8.env"
printf 'APP_SECRET=%s\nWORKER_API_ENABLED=true\nCLAUDE_MANAGER_ENABLED=true\nGITHUB_ISSUES_ENABLED=false\n' "$SECRET_MARKER" > "$ETC/app.env"

MANIFEST_SHA="$(sha256sum "$REPO/docs/releases/9.9/manifest.json" | cut -d' ' -f1)"
RELEASE_SH_SHA="$(sha256sum "$REPO/deploy/release.sh" | cut -d' ' -f1)"

stub() { cat > "$BIN/$1"; chmod +x "$BIN/$1"; }

stub sudo <<'EOF'
#!/usr/bin/env bash
[ "${1:-}" = -v ] && exit 0
[ "${1:-}" = rm ] && printf 'sudo %s\n' "$*" >> "$FAKE_CALL_LOG"
exec "$@"
EOF
stub id <<'EOF'
#!/usr/bin/env bash
[ "${1:-}" = -u ] && { echo "${FAKE_UID:-1000}"; exit 0; }
[ "${1:-}" = -un ] && { echo operator; exit 0; }
exit 0
EOF
stub install <<'EOF'
#!/usr/bin/env bash
dir=0; args=()
while [ $# -gt 0 ]; do
  case "$1" in -o|-g|-m) shift 2 ;; -d) dir=1; shift ;; *) args+=("$1"); shift ;; esac
done
if [ "$dir" = 1 ]; then mkdir -p "${args[@]}"; else cp "${args[0]}" "${args[1]}"; chmod +x "${args[1]}"; fi
EOF
stub stat <<'EOF'
#!/usr/bin/env bash
[ "${1:-}" = -c ] && [ "${2:-}" = %U ] && { echo "${FAKE_SRC_OWNER:-operator}"; exit 0; }
echo "${FAKE_STAT:-root:root 600}"
EOF
stub git <<'EOF'
#!/usr/bin/env bash
case "$1" in
  clone) dest="${@: -1}"; mkdir -p "$dest"; cp -R "$FAKE_REPO/." "$dest/" ;;
  -C) echo abc1234 ;;
esac
EOF
stub docker <<'EOF'
#!/usr/bin/env bash
printf 'docker %s\n' "$*" >> "$FAKE_CALL_LOG"
case "$1" in
  pull) exit "${FAKE_PULL_RC:-0}" ;;
  run)
    case "$*" in
      *" release train list "*) [ ! -s "$FAKE_TRAIN" ] || cat "$FAKE_TRAIN"; exit 0 ;;
      *" release train open "*)
        [ "${FAKE_OPEN_RC:-0}" = 0 ] || { echo "refused: train_daily_limit_exceeded"; exit 1; }
        echo "train=t1 date=2026-12-20 state=open manifest=none window=09:00 opened_by=1001 created_at=x" > "$FAKE_TRAIN"; exit 0 ;;
      *" release train attach "*)
        echo "train=t1 date=2026-12-20 state=manifest_attached manifest=$FAKE_DIGEST window=09:00 opened_by=1001 created_at=x" > "$FAKE_TRAIN"; exit 0 ;;
      *" release gate "*) echo "${FAKE_GATE_OUT:-gate=refused reasons=approval:no_approval,deploy_before_train_window}"; exit "${FAKE_GATE_RC:-1}" ;;
    esac
    echo "${FAKE_ADMIN_OUT:-}"; exit "${FAKE_ADMIN_RC:-0}" ;;
  inspect)
    echo "${FAKE_API_STARTED_AT:-2026-12-20T07:00:00.123456789Z}"
    exit 0
    ;;
  compose)
    if printf '%s\n' "$@" | grep -qx ps; then
      if printf '%s\n' "$@" | grep -qx -- -q; then
        printf '%s\n' "${FAKE_API_CID:-fake-api-cid-123}"
      else
        printf '%s\n' ${FAKE_RUNNING:-api notifier web worker}
      fi
      exit 0
    fi
    if printf '%s\n' "$@" | grep -qx api; then
      tail_n=""
      has_since=0
      expect_tail=0
      for a in "$@"; do
        if [ "$expect_tail" = 1 ]; then tail_n="$a"; expect_tail=0; continue; fi
        case "$a" in
          --tail=*) tail_n="${a#--tail=}" ;;
          --tail) expect_tail=1 ;;
          --since|--since=*) has_since=1 ;;
        esac
      done
      out_log=""
      if [ "$has_since" -eq 0 ] && [ -n "${FAKE_API_OLD_LOG:-}" ]; then
        out_log="${FAKE_API_OLD_LOG}"$'\n'
      fi
      out_log+="${FAKE_API_LOG-policy_loaded version=1.0.4}"
      if [ -n "$tail_n" ] && [ "$tail_n" != "all" ]; then
        printf '%s\n' "$out_log" | tail -n "$tail_n"
      else
        printf '%s\n' "$out_log"
      fi
      exit 0
    fi
    if printf '%s\n' "$@" | grep -qx worker; then echo "${FAKE_WORKER_LOG:-worker started: remote}"; exit 0; fi ;;
esac
EOF
stub psql <<'EOF'
#!/usr/bin/env bash
# Like the real psql run by root: no ~/.pgpass, so it needs PG* from the release-env and -w to avoid prompting.
printf 'psql PGHOST=%s PGUSER=%s PGDATABASE=%s PGPASSFILE=%s %s\n' "${PGHOST:-}" "${PGUSER:-}" "${PGDATABASE:-}" "${PGPASSFILE:-}" "$1" >> "$FAKE_CALL_LOG"
if [ "$1" != -w ] || [ -z "${PGHOST:-}" ] || [ -z "${PGUSER:-}" ] || [ -z "${PGDATABASE:-}" ]; then
  echo "Password for user x: psql: error: password authentication failed" >&2; exit 2
fi
sql="${@: -1}"
case "$sql" in
  *server_version_num*) echo "${FAKE_PG_NUM:-160004}" ;;
  *pg_stat_activity*) echo "${FAKE_LONG_TX:-0}" ;;
  *project_repositories*) echo "${FAKE_LINKED:-1}" ;;
  *release_approval_verifications*) echo "${FAKE_VERIFICATION:-}" ;;
  *release_approvals*) printf 'receipt-query %s\n' "$sql" >> "$FAKE_CALL_LOG"; echo "${FAKE_RECEIPTS:-1}" ;;
  *schema_migrations*) echo "${FAKE_MIG:-0046|fake_previous}" ;;
  *agent_runs*) echo "${FAKE_INFLIGHT:-0}" ;;
  *"15 minutes"*) echo "${FAKE_ACTIVE_WORKERS:-1}" ;;
  *last_heartbeat_at*) echo "${FAKE_HB:-1}" ;;
  *worker_instances*) echo "${FAKE_WORKERS:-1}" ;;
esac
EOF
stub curl <<'EOF'
#!/usr/bin/env bash
url="${@: -1}"
case "$url" in
  */health/ready) printf 'HTTP/1.1 200 OK\nx-content-type-options: nosniff\nx-frame-options: DENY\ncontent-security-policy: default-src none\nreferrer-policy: no-referrer\ncross-origin-resource-policy: same-origin\n' ;;
  */frame-policy) printf '404' ;;
  */instances) printf '%s' "${FAKE_WAPI:-401}" ;;
esac
EOF
stub date <<EOF
#!/usr/bin/env bash
if [ "\$#" = 1 ] && [ "\$1" = +%s ] && [ -n "\${FAKE_NOW:-}" ]; then echo "\$FAKE_NOW"; exit 0; fi
exec "$REAL_DATE" "\$@"
EOF

export PATH="$BIN:$PATH"
export DEPLOY_DIR="$OPT" AIDEVTEAM_ETC_DIR="$ETC" RELEASE_STATE_DIR="$STATE" RELEASE_FILE_OWNER=root RELEASE_SRC_PREFIX="$TMP/aidevteam-src"
export FAKE_REPO="$REPO" FAKE_CALL_LOG="$CALLS" FAKE_MANIFEST_VERSION="$VERSION" FAKE_TARGET_SHA="$TARGET_SHA"
export FAKE_TRAIN="$TMP/train.txt" FAKE_DIGEST="$DIGEST" RELEASE_RECEIPT_TRIES=2 RELEASE_RECEIPT_SLEEP=0
export FAKE_NEW_IMAGE_API="$API" FAKE_NEW_IMAGE_WEB="$WEB"
export FAKE_ADMIN_OUT="digest=$DIGEST target_sha=$TARGET_SHA created"
export RELEASE_RUN_ALLOW_NO_TTY=1 RELEASE_HEARTBEAT_TRIES=2 RELEASE_HEARTBEAT_SLEEP=0

PASS=0; FAIL=0
pass() { echo "PASS $*"; PASS=$((PASS + 1)); }
fail() { echo "FAIL $*"; FAIL=$((FAIL + 1)); }
expect() { # expect <name> <want_rc> <got_rc> <out> [must_contain]...
  local name="$1" want="$2" got="$3" out="$4"; shift 4
  if [ "$got" != "$want" ]; then fail "$name: exit $got (want $want)"; printf '%s\n' "$out" | tail -n 8; return; fi
  for s in "$@"; do
    if ! printf '%s\n' "$out" | grep -qF -- "$s"; then fail "$name: output lacks '$s'"; printf '%s\n' "$out" | tail -n 8; return; fi
  done
  if printf '%s\n' "$out" | grep -qF "$SECRET_MARKER"; then fail "$name: leaked app.env value"; return; fi
  pass "$name"
}
finish() { echo "passed=$PASS failed=$FAIL"; [ "$FAIL" -eq 0 ]; }

# For the release-prepare.sh tests, which set SCRIPT. MODE="" runs the default (gate) mode.
reset_vps() {
  rm -rf "$STATE"/* "$ETC/release-$VERSION.env" "$OPT"/*.before-* "$OPT/evidence" "$OPT/release-run.sh"
  printf '#!/usr/bin/env bash\necho old release.sh\n' > "$OPT/release.sh"
  for f in deploy.sh smoke.sh backup.sh restore.sh collect-evidence.sh compose.yaml; do cp "$REPO/deploy/$f" "$OPT/$f"; done
  cp "$ROOT/policies/approval-policy.yaml" "$REPO/policies/approval-policy.yaml"
  cp "$ROOT/deploy/release-run.sh" "$REPO/deploy/release-run.sh"
  : > "$CALLS"; rm -f "$FAKE_TRAIN"
}
run_prepare() {
  bash "$SCRIPT" --manifest-path docs/releases/9.9/manifest.json --manifest-sha256 "${M_SHA:-$MANIFEST_SHA}" \
    --release-sh-sha256 "$RELEASE_SH_SHA" --manifest-digest "$DIGEST" \
    --expected-flags "${FLAGS:-WORKER_API_ENABLED,CLAUDE_MANAGER_ENABLED}" --prev-env "$ETC/release-9.8.env" \
    --not-before "${NB:-2026-12-20 09:00}" --github-user-id 1001 ${MODE---manual-approval --skip-public-smoke} "$@" 2>&1
}

# Make python3 unusable to exercise the node fallback (also hides the Windows Store alias).
hide_python() { printf '#!/usr/bin/env bash\nexit 1\n' > "$BIN/python3"; chmod +x "$BIN/python3"; }
