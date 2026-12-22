#!/usr/bin/env bash
# Tests for MO-10 per-org runner provisioning (add-org-runner.sh, aidevteam-remote-worker@.service,
# preflight.sh --org, measure-concurrency.sh). Uses temp directories and stub binaries; no root, docker,
# systemd, or real VPS required. Test data is fake ("acme-org", "beta-org", control-center.example.invalid).
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
ADD_SCRIPT="$ROOT/deploy/runner/add-org-runner.sh"
PREFLIGHT="$ROOT/deploy/runner/preflight.sh"
MEASURE="$ROOT/deploy/runner/measure-concurrency.sh"
TEMPLATE_UNIT="$ROOT/deploy/runner/aidevteam-remote-worker@.service"
LEGACY_UNIT="$ROOT/deploy/runner/aidevteam-remote-worker.service"

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
BIN="$TMP/bin"; mkdir -p "$BIN"
export RUNNER_HOME="$TMP/opt"
export RUNNER_DATA="$TMP/srv"
export RUNNER_ETC="$TMP/etc"
export SYSTEMD_DIR="$TMP/systemd"
export RUNNER_USER="aidevrunner"
export STUB_LOG="$TMP/stubs.log"

URL="https://control-center.example.invalid/api"
MARKER="fake_org_worker_token_do_not_print_0123456789"

# ---------- stubs (no root / docker / systemd needed) ----------
cat > "$BIN/id" <<'EOF'
#!/usr/bin/env bash
if [ "$1" = "-u" ] && [ $# -eq 1 ]; then
  echo "${FAKE_CALLER_UID:-0}"
  exit 0
fi
if [ "$1" = "-u" ] && [ $# -eq 2 ]; then
  [ "${FAKE_RUNNER_UID:-998}" = "missing" ] && exit 1
  echo "${FAKE_RUNNER_UID:-998}"
  exit 0
fi
echo 0
EOF

cat > "$BIN/systemctl" <<'EOF'
#!/usr/bin/env bash
echo "systemctl $*" >> "$STUB_LOG"
exit 0
EOF

# Minimal install(1) stub for unprivileged / cross-platform tests: ignores -o/-g, handles -d and -m.
cat > "$BIN/install" <<'EOF'
#!/usr/bin/env bash
echo "install $*" >> "$STUB_LOG"
dir_mode=false
mode=""
args=()
while [ $# -gt 0 ]; do
  case "$1" in
    -d) dir_mode=true; shift ;;
    -m) mode="$2"; shift 2 ;;
    -o|-g) shift 2 ;;
    *) args+=("$1"); shift ;;
  esac
done
if $dir_mode; then
  for d in "${args[@]}"; do
    mkdir -p "$d"
    [ -n "$mode" ] && chmod "$mode" "$d" 2>/dev/null || true
  done
else
  src="${args[0]}"
  dst="${args[1]}"
  mkdir -p "$(dirname "$dst")"
  cp "$src" "$dst"
  [ -n "$mode" ] && chmod "$mode" "$dst" 2>/dev/null || true
fi
EOF

cat > "$BIN/docker" <<'EOF'
#!/usr/bin/env bash
if [ "$1" = "info" ]; then
  case "$3" in
    *Runtimes*) echo '{"runc":{},"runsc":{}}' ;;
    *SecurityOptions*) echo '["name=seccomp,profile=builtin","name=userns"]' ;;
  esac
  exit 0
fi
exit 1
EOF

cat > "$BIN/curl" <<'EOF'
#!/usr/bin/env bash
exit "${FAKE_CURL_RC:-0}"
EOF

cat > "$BIN/setfacl" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF

cat > "$BIN/stat" <<'EOF'
#!/usr/bin/env bash
# stat -c FORMAT FILE
fmt="$2"
target="$3"
case "$target" in
  *.token|*worker-token)
    [ "$fmt" = "%a %U %s" ] && echo "${FAKE_TOKEN_STAT:-400 aidevrunner 64}"
    ;;
  *.env)
    [ "$fmt" = "%a %G" ] && echo "${FAKE_ENV_STAT:-640 aidevrunner}"
    ;;
  *)
    [ "$fmt" = "%a %U %G" ] && echo "${FAKE_ORG_DIR_STAT:-750 aidevrunner aidevrunner}"
    ;;
esac
EOF

cat > "$BIN/iptables" <<'EOF'
#!/usr/bin/env bash
if [ "$1" = "-C" ] && [ "$2" = "OUTPUT" ]; then exit 0; fi
if [ "$1" = "-S" ] && [ "$2" = "AIDEV-RUNNER-HOST-OUT" ]; then
  echo "-A AIDEV-RUNNER-HOST-OUT -j REJECT"
  exit 0
fi
exit 1
EOF
cp "$BIN/iptables" "$BIN/ip6tables"

chmod +x "$BIN/"*
export PATH="$BIN:$PATH"

pass=0; fail=0
ok()  { echo "PASS  $1"; pass=$((pass + 1)); }
bad() { echo "FAIL  $1"; [ $# -gt 1 ] && echo "$2" | sed 's/^/      /'; fail=$((fail + 1)); }

reset_state() {
  rm -rf "$RUNNER_HOME" "$RUNNER_DATA" "$RUNNER_ETC" "$SYSTEMD_DIR"
  mkdir -p "$RUNNER_HOME/current/app/dist" "$RUNNER_DATA" "$RUNNER_ETC/orgs" "$SYSTEMD_DIR"
  printf '#!/usr/bin/env bash\necho v24.22.3\n' > "$RUNNER_HOME/current/node"
  chmod +x "$RUNNER_HOME/current/node"
  : > "$RUNNER_HOME/current/app/dist/remote-worker-main.js"
  : > "$STUB_LOG"
}

seed_org() {
  local org="$1" conc="${2:-1}" label="${3:-runner-$1}"
  mkdir -p "$RUNNER_DATA/orgs/$org/repos" "$RUNNER_DATA/orgs/$org/worktrees" "$RUNNER_ETC/orgs"
  printf '%s' "$MARKER" > "$RUNNER_ETC/orgs/$org.token"
  cat > "$RUNNER_ETC/orgs/$org.env" <<EOF
CONTROL_CENTER_URL=$URL
WORKER_API_TOKEN_FILE=$RUNNER_ETC/orgs/$org.token
WORKER_LABEL=$label
WORKER_CONCURRENCY=$conc
RUNNER_TIMEOUT_MS=900000
CODING_RUNNER_REPO_ROOT=$RUNNER_DATA/orgs/$org/repos
CODING_RUNNER_WORKTREE_ROOT=$RUNNER_DATA/orgs/$org/worktrees
WORKER_REMOTE_PUBLISH_ENABLED=false
CODING_TEST_SANDBOX_ENABLED=false
CODING_TEST_USERNS_UID_BASE=
EOF
}

# ---------- 1. systemd template & legacy unit ----------
has()   { grep -qE "$2" "$1" && ok "$3" || bad "$3"; }
lacks() { grep -qE "$2" "$1" && bad "$3" || ok "$3"; }

has "$TEMPLATE_UNIT" '^EnvironmentFile=/etc/aidevteam-runner/orgs/%i\.env$' "template unit uses per-org EnvironmentFile"
has "$TEMPLATE_UNIT" '^ReadWritePaths=/srv/aidevteam-runner/orgs/%i$' "template unit restricts ReadWritePaths to org dir"
for h in '^User=aidevrunner$' '^SupplementaryGroups=docker$' '^NoNewPrivileges=yes$' '^PrivateTmp=yes$' '^ProtectSystem=strict$' '^ProtectHome=yes$' '^ProtectKernelTunables=yes$' '^ProtectKernelModules=yes$' '^ProtectControlGroups=yes$' '^RestrictSUIDSGID=yes$' '^LockPersonality=yes$' '^UMask=0027$' '^TimeoutStopSec=1000$'; do
  has "$TEMPLATE_UNIT" "$h" "template unit hardening: $h"
done
lacks "$TEMPLATE_UNIT" '^Environment=.*(TOKEN|KEY|SECRET|PASSWORD|DATABASE_URL)' "template unit has no secrets in Environment="
lacks "$TEMPLATE_UNIT" '^User=root' "template unit does not run as root"
has "$LEGACY_UNIT" '^EnvironmentFile=/etc/aidevteam-runner/remote-worker\.env$' "legacy unit preserved intact"
has "$LEGACY_UNIT" '^ReadWritePaths=/srv/aidevteam-runner$' "legacy unit ReadWritePaths preserved"

# ---------- 2. add-org-runner.sh argument validation & dry-run ----------
reset_state
expect_add() {
  local name="$1" want="$2" needle="$3"; shift 3
  local out code
  out="$(bash "$ADD_SCRIPT" "$@" 2>&1)"; code=$?
  if [ "$code" -eq "$want" ] && grep -qF -- "$needle" <<<"$out"; then
    ok "$name"
  else
    bad "$name (exit=$code want=$want, missing: $needle)" "$out"
  fi
}

expect_add "requires --org" 2 "--org is required" --dry-run
for bad_slug in "A" "BadOrg" "-acme" "a" "$(printf 'a%.0s' {1..64})" "org/x" "org..x" "org;id"; do
  expect_add "rejects invalid slug '$bad_slug'" 2 "--org must match" --org "$bad_slug" --dry-run
done
expect_add "rejects concurrency 0" 2 "--concurrency must be 1 or 2" --org acme-org --concurrency 0 --dry-run
expect_add "rejects concurrency 3" 2 "--concurrency must be 1 or 2" --org acme-org --concurrency 3 --dry-run
expect_add "rejects invalid global cap" 2 "--global-cap must be a positive integer" --org acme-org --global-cap 0 --dry-run

# --dry-run changes nothing on disk and does not invoke systemctl
rm -rf "$RUNNER_DATA/orgs" "$RUNNER_ETC/orgs"
: > "$STUB_LOG"
out="$(bash "$ADD_SCRIPT" --org acme-org --concurrency 2 --dry-run 2>&1)"; code=$?
if [ "$code" -eq 0 ] \
  && [ ! -d "$RUNNER_DATA/orgs/acme-org" ] \
  && [ ! -e "$RUNNER_ETC/orgs/acme-org.env" ] \
  && [ ! -e "$SYSTEMD_DIR/aidevteam-remote-worker@.service" ] \
  && ! grep -q "systemctl" "$STUB_LOG" \
  && grep -qF "DRY-RUN:" <<<"$out" \
  && grep -qF "node packages/db/dist/admin-cli.js runner credential create acme-org runner-acme-org 90 <github_user_id> --max-concurrency 2" <<<"$out"; then
  ok "--dry-run creates nothing, skips systemctl, and prints real MO-04 admin-cli instruction"
else
  bad "--dry-run left side effects or wrong output (code=$code)" "$out"
fi

# ---------- 3. provisioning, idempotency (no env overwrite), cap enforcement ----------
reset_state
out="$(bash "$ADD_SCRIPT" --org acme-org --concurrency 2 2>&1)"; code=$?
if [ "$code" -eq 0 ] \
  && [ -d "$RUNNER_DATA/orgs/acme-org/repos" ] \
  && [ -d "$RUNNER_DATA/orgs/acme-org/worktrees" ] \
  && [ -f "$RUNNER_ETC/orgs/acme-org.env" ] \
  && [ -f "$SYSTEMD_DIR/aidevteam-remote-worker@.service" ] \
  && grep -qF "systemctl daemon-reload" "$STUB_LOG" \
  && ! grep -qF "systemctl enable" "$STUB_LOG" \
  && grep -qxF "WORKER_API_TOKEN_FILE=$RUNNER_ETC/orgs/acme-org.token" "$RUNNER_ETC/orgs/acme-org.env" \
  && grep -qxF "WORKER_LABEL=runner-acme-org" "$RUNNER_ETC/orgs/acme-org.env" \
  && grep -qxF "WORKER_CONCURRENCY=2" "$RUNNER_ETC/orgs/acme-org.env" \
  && grep -qxF "CODING_RUNNER_REPO_ROOT=$RUNNER_DATA/orgs/acme-org/repos" "$RUNNER_ETC/orgs/acme-org.env" \
  && grep -qxF "CODING_RUNNER_WORKTREE_ROOT=$RUNNER_DATA/orgs/acme-org/worktrees" "$RUNNER_ETC/orgs/acme-org.env" \
  && grep -qxF "WORKER_REMOTE_PUBLISH_ENABLED=false" "$RUNNER_ETC/orgs/acme-org.env"; then
  ok "provisions org dirs, unit template, and env file without starting service"
else
  bad "provisioning failed (code=$code)" "$out"
fi

# Never overwrite existing env file
printf '# custom kept line\nCONTROL_CENTER_URL=https://kept.example.invalid/api\nWORKER_CONCURRENCY=2\n' > "$RUNNER_ETC/orgs/acme-org.env"
out="$(bash "$ADD_SCRIPT" --org acme-org --concurrency 1 2>&1)"; code=$?
if [ "$code" -eq 0 ] \
  && grep -qF "keep existing" <<<"$out" \
  && grep -qF "https://kept.example.invalid/api" "$RUNNER_ETC/orgs/acme-org.env"; then
  ok "does not overwrite existing org env file and does not double-count itself against cap"
else
  bad "existing env overwrite or re-run cap failure (code=$code)" "$out"
fi

# Global cap enforcement: legacy (1) + acme-org (2) = 3 -> adding beta-org (1) fails at default cap 3
printf 'WORKER_CONCURRENCY=1\n' > "$RUNNER_ETC/remote-worker.env"
out="$(bash "$ADD_SCRIPT" --org beta-org --concurrency 1 2>&1)"; code=$?
if [ "$code" -ne 0 ] && grep -qF "exceeds global cap (3)" <<<"$out" && [ ! -e "$RUNNER_ETC/orgs/beta-org.env" ]; then
  ok "rejects adding org when legacy + org concurrency exceeds default global cap 3"
else
  bad "should reject when cap exceeded (code=$code)" "$out"
fi

# Raising --global-cap to 4 allows beta-org
out="$(bash "$ADD_SCRIPT" --org beta-org --concurrency 1 --global-cap 4 2>&1)"; code=$?
if [ "$code" -eq 0 ] && [ -f "$RUNNER_ETC/orgs/beta-org.env" ]; then
  ok "allows adding org when --global-cap 4 covers total concurrency"
else
  bad "--global-cap 4 should allow (code=$code)" "$out"
fi

# Static check: add-org-runner.sh never reads any token file
if grep -nE '(cat|source|grep|head|tail|cut|sha256sum|base64|xxd|od)[[:space:]][^#]*(token|TOKEN_PATH)' "$ADD_SCRIPT" | grep -v '^[0-9]\+:#' >/dev/null; then
  bad "add-org-runner.sh must never read token files"
else
  ok "add-org-runner.sh never reads token files"
fi

# ---------- 4. --remove does not delete data ----------
reset_state
seed_org acme-org 1
out="$(bash "$ADD_SCRIPT" --remove --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 0 ] \
  && grep -qF "systemctl disable --now aidevteam-remote-worker@acme-org" "$STUB_LOG" \
  && grep -qF "runner credential list acme-org" <<<"$out" \
  && grep -qF "runner credential revoke <credential_id> <github_user_id>" <<<"$out" \
  && [ -d "$RUNNER_DATA/orgs/acme-org/repos" ] \
  && [ -d "$RUNNER_DATA/orgs/acme-org/worktrees" ] \
  && [ -f "$RUNNER_ETC/orgs/acme-org.env" ] \
  && [ -f "$RUNNER_ETC/orgs/acme-org.token" ]; then
  ok "--remove disables service and keeps org data, env, and token untouched"
else
  bad "--remove failed or deleted data (code=$code)" "$out"
fi

# ---------- 5. preflight.sh --org checks ----------
reset_state
seed_org acme-org 1
seed_org beta-org 2
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 0 ] && grep -qF "PREFLIGHT PASS" <<<"$out" && ! grep -qF "$MARKER" <<<"$out"; then
  ok "preflight --org passes for isolated orgs within cap and never prints token"
else
  bad "preflight --org happy path failed (code=$code)" "$out"
fi

# Invalid --org slug
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org "Bad_Org" 2>&1)"; code=$?
if [ "$code" -eq 2 ] && grep -qF -- "--org must match" <<<"$out"; then
  ok "preflight rejects invalid --org slug"
else
  bad "preflight should reject invalid --org slug (code=$code)" "$out"
fi

# Missing org directory
reset_state; seed_org acme-org 1
rm -rf "$RUNNER_DATA/orgs/acme-org/worktrees"
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "FAIL  org directory missing" <<<"$out"; then
  ok "preflight fails when org worktrees directory is missing"
else
  bad "preflight should fail on missing org directory (code=$code)" "$out"
fi

# Wrong org directory mode
reset_state; seed_org acme-org 1
out="$(FAKE_ORG_DIR_STAT="755 root aidevrunner" bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "want 750 aidevrunner:aidevrunner" <<<"$out"; then
  ok "preflight fails on wrong org directory permissions/owner"
else
  bad "preflight should fail on wrong org dir perms (code=$code)" "$out"
fi

# Env points to wrong repo root
reset_state; seed_org acme-org 1
sed -i "s|CODING_RUNNER_REPO_ROOT=.*|CODING_RUNNER_REPO_ROOT=$RUNNER_DATA/orgs/other/repos|" "$RUNNER_ETC/orgs/acme-org.env"
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "FAIL  org env CODING_RUNNER_REPO_ROOT does not point to" <<<"$out"; then
  ok "preflight fails when org env CODING_RUNNER_REPO_ROOT points elsewhere"
else
  bad "preflight should fail on mismatched CODING_RUNNER_REPO_ROOT (code=$code)" "$out"
fi

# Two orgs sharing directory
reset_state; seed_org acme-org 1; seed_org beta-org 1
sed -i "s|CODING_RUNNER_WORKTREE_ROOT=.*|CODING_RUNNER_WORKTREE_ROOT=$RUNNER_DATA/orgs/acme-org/worktrees|" "$RUNNER_ETC/orgs/beta-org.env"
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "org isolation violation" <<<"$out" && grep -qF "CODING_RUNNER_WORKTREE_ROOT" <<<"$out"; then
  ok "preflight catches two orgs sharing worktree directory"
else
  bad "preflight should catch shared directory (code=$code)" "$out"
fi

# Two orgs sharing token file
reset_state; seed_org acme-org 1; seed_org beta-org 1
sed -i "s|WORKER_API_TOKEN_FILE=.*|WORKER_API_TOKEN_FILE=$RUNNER_ETC/orgs/acme-org.token|" "$RUNNER_ETC/orgs/beta-org.env"
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "org isolation violation" <<<"$out" && grep -qF "WORKER_API_TOKEN_FILE" <<<"$out"; then
  ok "preflight catches two orgs sharing token file"
else
  bad "preflight should catch shared token file (code=$code)" "$out"
fi

# Two orgs sharing label
reset_state; seed_org acme-org 1; seed_org beta-org 1
sed -i "s|WORKER_LABEL=.*|WORKER_LABEL=runner-acme-org|" "$RUNNER_ETC/orgs/beta-org.env"
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "org isolation violation" <<<"$out" && grep -qF "WORKER_LABEL" <<<"$out"; then
  ok "preflight catches two orgs sharing WORKER_LABEL"
else
  bad "preflight should catch shared label (code=$code)" "$out"
fi

# Total concurrency exceeds cap
reset_state; seed_org acme-org 2; seed_org beta-org 2
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org --global-cap 3 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "FAIL  total runner concurrency 4 exceeds global cap 3" <<<"$out"; then
  ok "preflight fails when total concurrency exceeds global cap"
else
  bad "preflight should fail when cap exceeded (code=$code)" "$out"
fi

# ---------- 6. measure-concurrency.sh (synthetic fixture only; VPS R-36 is NOT RUN) ----------
cat > "$TMP/runs.json" <<'EOF'
{
  "items": [
    { "id": "r1", "workerSlug": "w1", "status": "SUCCEEDED", "startedAt": "2026-12-22T10:00:00Z", "finishedAt": "2026-12-22T10:00:10Z" },
    { "id": "r2", "workerSlug": "w1", "status": "SUCCEEDED", "startedAt": "2026-12-22T10:01:00Z", "finishedAt": "2026-12-22T10:01:20Z" },
    { "id": "r3", "workerSlug": "w2", "status": "FAILED",    "startedAt": "2026-12-22T10:01:05Z", "finishedAt": "2026-12-22T10:01:25Z" },
    { "id": "r4", "workerSlug": "w1", "status": "SUCCEEDED", "startedAt": "2026-12-22T10:02:00Z", "finishedAt": "2026-12-22T10:02:30Z" },
    { "id": "r5", "workerSlug": "w2", "status": "SUCCEEDED", "startedAt": "2026-12-22T10:02:05Z", "finishedAt": "2026-12-22T10:02:35Z" },
    { "id": "r6", "workerSlug": "w3", "status": "SUCCEEDED", "startedAt": "2026-12-22T10:02:10Z", "finishedAt": "2026-12-22T10:02:40Z" }
  ]
}
EOF
out="$(bash "$MEASURE" --runs-json "$TMP/runs.json" 2>&1)"; code=$?
if [ "$code" -eq 0 ] \
  && grep -qF "| 1 | 1 | 1 | 0 | 10.00 |" <<<"$out" \
  && grep -qF "| 2 | 2 | 1 | 1 | 20.00 |" <<<"$out" \
  && grep -qF "| 3 | 3 | 3 | 0 | 30.00 |" <<<"$out"; then
  ok "measure-concurrency.sh computes concurrency 1, 2, 3 buckets from runs JSON"
else
  bad "measure-concurrency.sh JSON output mismatch (code=$code)" "$out"
fi

cat > "$TMP/bench.log" <<'EOF'
concurrency=1 duration_ms=12000 status=SUCCEEDED
concurrency=2 duration_s=24.5 status=SUCCEEDED
concurrency=3 duration_ms=45000 status=FAILED
EOF
out="$(bash "$MEASURE" --log-file "$TMP/bench.log" 2>&1)"; code=$?
if [ "$code" -eq 0 ] && grep -qF "| 1 | 1 | 1 | 0 | 12.00 |" <<<"$out" && grep -qF "| 3 | 1 | 0 | 1 | 45.00 |" <<<"$out"; then
  ok "measure-concurrency.sh aggregates structured log file"
else
  bad "measure-concurrency.sh log output mismatch (code=$code)" "$out"
fi

out="$(bash "$MEASURE" --api-url "http://remote.example.invalid/api" 2>&1)"; code=$?
if [ "$code" -eq 2 ] && grep -qF "must be https" <<<"$out"; then
  ok "measure-concurrency.sh rejects plain http for remote API"
else
  bad "measure-concurrency.sh should reject plain http (code=$code)" "$out"
fi

echo "---"
echo "test_runner_per_org: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
