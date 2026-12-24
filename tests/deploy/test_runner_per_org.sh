#!/usr/bin/env bash
# Tests for MO-10 / MO-10b per-org runner provisioning and per-org Linux user isolation
# (org-user-lib.sh, add-org-runner.sh, aidevteam-remote-worker@.service, preflight.sh --org,
# measure-concurrency.sh). Uses temp directories and stub binaries; no root, docker, systemd,
# or real VPS required. Test data is fake ("acme-org", "beta-org", control-center.example.invalid).
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
ORG_USER_LIB="$ROOT/deploy/runner/org-user-lib.sh"
ADD_SCRIPT="$ROOT/deploy/runner/add-org-runner.sh"
PREFLIGHT="$ROOT/deploy/runner/preflight.sh"
MEASURE="$ROOT/deploy/runner/measure-concurrency.sh"
TEMPLATE_UNIT="$ROOT/deploy/runner/aidevteam-remote-worker@.service"
LEGACY_UNIT="$ROOT/deploy/runner/aidevteam-remote-worker.service"

# shellcheck source=deploy/runner/org-user-lib.sh
source "$ORG_USER_LIB"

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
BIN="$TMP/bin"; mkdir -p "$BIN"
export RUNNER_HOME="$TMP/opt"
export RUNNER_DATA="$TMP/srv"
export RUNNER_ETC="$TMP/etc"
export SYSTEMD_DIR="$TMP/systemd"
export RUNNER_USER="aidevrunner"
export STUB_LOG="$TMP/stubs.log"
export FAKE_USERS_DB="$TMP/users.db"
export FAKE_ORG_USER_LIB="$ORG_USER_LIB"

URL="https://control-center.example.invalid/api"
MARKER="fake_org_worker_token_do_not_print_0123456789"
LONG_SLUG="acme-very-long-organization-slug-name-exceeding-limit-1234567"
LONG_SLUG_2="acme-very-long-organization-slug-name-exceeding-limit-abcdefg"

# ---------- stubs (no root / docker / systemd needed) ----------
cat > "$BIN/id" <<'EOF'
#!/usr/bin/env bash
if [ "$1" = "-u" ] && [ $# -eq 1 ]; then
  echo "${FAKE_CALLER_UID:-0}"
  exit 0
fi
if [ "$1" = "-u" ] && [ $# -eq 2 ]; then
  target="$2"
  if [ "${FAKE_RUNNER_UID:-}" = "missing" ] && [ "$target" = "aidevrunner" ]; then
    exit 1
  fi
  if [ -n "${FAKE_MISSING_USER:-}" ] && [ "$target" = "$FAKE_MISSING_USER" ]; then
    exit 1
  fi
  if [ -f "$FAKE_USERS_DB" ]; then
    ln_no="$(grep -nxF "$target" "$FAKE_USERS_DB" | head -n 1 | cut -d: -f1 || true)"
    if [ -n "$ln_no" ]; then
      echo $((900 + ln_no))
      exit 0
    fi
  fi
  exit 1
fi
if [ "$1" = "-gn" ] && [ $# -eq 2 ]; then
  target="$2"
  if [ -n "${FAKE_PRIMARY_GROUP:-}" ]; then
    echo "$FAKE_PRIMARY_GROUP"
    exit 0
  fi
  if [ -f "$FAKE_USERS_DB" ] && grep -qxF "$target" "$FAKE_USERS_DB"; then
    echo "$target"
    exit 0
  fi
  exit 1
fi
echo 0
EOF

cat > "$BIN/useradd" <<'EOF'
#!/usr/bin/env bash
echo "useradd $*" >> "$STUB_LOG"
user="${!#}"
touch "$FAKE_USERS_DB"
if ! grep -qxF "$user" "$FAKE_USERS_DB"; then
  printf '%s\n' "$user" >> "$FAKE_USERS_DB"
fi
exit 0
EOF

cat > "$BIN/getent" <<'EOF'
#!/usr/bin/env bash
if [ "$1" = "group" ] && [ $# -eq 2 ]; then
  [ -f "$FAKE_USERS_DB" ] && grep -qxF "$2" "$FAKE_USERS_DB" && exit 0
  exit 2
fi
exit 2
EOF

cat > "$BIN/chown" <<'EOF'
#!/usr/bin/env bash
echo "chown $*" >> "$STUB_LOG"
exit 0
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

resolve_user() {
  local s="$1"
  if [ "${#s}" -le 20 ]; then
    printf 'aidevrunner-%s\n' "$s"
  else
    # shellcheck source=deploy/runner/org-user-lib.sh
    source "$FAKE_ORG_USER_LIB"
    org_linux_user "$s" 2>/dev/null || printf 'aidevrunner-%s\n' "$s"
  fi
}

mode="750"
user="aidevrunner"
group="aidevrunner"
size="64"

case "$target" in
  */worker-token)
    mode="400"; user="aidevrunner"; group="aidevrunner"; size="64"
    ;;
  */remote-worker.env)
    mode="640"; user="root"; group="aidevrunner"; size="128"
    ;;
  */orgs/*.token)
    slug="$(basename "$target" .token)"
    u="$(resolve_user "$slug")"
    mode="400"; user="$u"; group="$u"; size="64"
    ;;
  */orgs/*.env)
    slug="$(basename "$target" .env)"
    u="$(resolve_user "$slug")"
    mode="640"; user="root"; group="$u"; size="128"
    ;;
  */user.conf)
    mode="644"; user="root"; group="root"; size="64"
    ;;
  */orgs|"$RUNNER_DATA"|"$RUNNER_ETC")
    mode="711"; user="root"; group="root"; size="0"
    ;;
  */orgs/*)
    rest="${target#*/orgs/}"
    slug="${rest%%/*}"
    u="$(resolve_user "$slug")"
    mode="750"; user="$u"; group="$u"; size="0"
    ;;
esac

if [ -n "${FAKE_STAT_MATCH:-}" ] && [[ "$target" == *"$FAKE_STAT_MATCH"* ]]; then
  [ -n "${FAKE_STAT_MODE:-}" ] && mode="$FAKE_STAT_MODE"
  [ -n "${FAKE_STAT_USER:-}" ] && user="$FAKE_STAT_USER"
  [ -n "${FAKE_STAT_GROUP:-}" ] && group="$FAKE_STAT_GROUP"
  [ -n "${FAKE_STAT_SIZE:-}" ] && size="$FAKE_STAT_SIZE"
fi

case "$fmt" in
  "%a %U %s") echo "$mode $user $size" ;;
  "%G")       echo "$group" ;;
  "%a %G")    echo "$mode $group" ;;
  "%U")       echo "$user" ;;
  "%a %U")    echo "$mode $user" ;;
  "%a %U %G") echo "$mode $user $group" ;;
esac
EOF

cat > "$BIN/iptables" <<'EOF'
#!/usr/bin/env bash
echo "iptables $*" >> "$STUB_LOG"
if [ "$1" = "-C" ] && [ "$2" = "OUTPUT" ]; then
  [ "${FAKE_FW_V4_HOOK:-ok}" = "ok" ] && exit 0
  exit 1
fi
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
  rm -rf "$RUNNER_HOME" "$RUNNER_DATA" "$RUNNER_ETC" "$SYSTEMD_DIR" "$FAKE_USERS_DB"
  mkdir -p "$RUNNER_HOME/current/app/dist" "$RUNNER_DATA/orgs" "$RUNNER_ETC/orgs" "$SYSTEMD_DIR"
  printf 'aidevrunner\n' > "$FAKE_USERS_DB"
  printf '#!/usr/bin/env bash\necho v24.22.3\n' > "$RUNNER_HOME/current/node"
  chmod +x "$RUNNER_HOME/current/node"
  : > "$RUNNER_HOME/current/app/dist/remote-worker-main.js"
  cp "$TEMPLATE_UNIT" "$SYSTEMD_DIR/aidevteam-remote-worker@.service"
  : > "$STUB_LOG"
}

seed_org() {
  local org="$1" conc="${2:-1}" label="${3:-runner-$1}"
  local org_user
  org_user="$(org_linux_user "$org")"
  if ! grep -qxF "$org_user" "$FAKE_USERS_DB" 2>/dev/null; then
    printf '%s\n' "$org_user" >> "$FAKE_USERS_DB"
  fi
  mkdir -p "$RUNNER_DATA/orgs/$org/repos" "$RUNNER_DATA/orgs/$org/worktrees" "$RUNNER_ETC/orgs" \
    "$SYSTEMD_DIR/aidevteam-remote-worker@${org}.service.d"
  printf '%s' "$MARKER" > "$RUNNER_ETC/orgs/$org.token"
  printf '[Service]\nUser=%s\nGroup=%s\n' "$org_user" "$org_user" \
    > "$SYSTEMD_DIR/aidevteam-remote-worker@${org}.service.d/user.conf"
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

has "$TEMPLATE_UNIT" '^User=aidevrunner-%i$' "template unit sets per-instance User=aidevrunner-%i"
has "$TEMPLATE_UNIT" '^Group=aidevrunner-%i$' "template unit sets per-instance Group=aidevrunner-%i"
lacks "$TEMPLATE_UNIT" '^User=aidevrunner$' "template unit does not run as shared aidevrunner"
lacks "$TEMPLATE_UNIT" '^Group=aidevrunner$' "template unit does not use shared aidevrunner group"
has "$TEMPLATE_UNIT" '^EnvironmentFile=/etc/aidevteam-runner/orgs/%i\.env$' "template unit uses per-org EnvironmentFile"
has "$TEMPLATE_UNIT" '^ReadWritePaths=/srv/aidevteam-runner/orgs/%i$' "template unit restricts ReadWritePaths to org dir"
for h in '^SupplementaryGroups=docker$' '^NoNewPrivileges=yes$' '^PrivateTmp=yes$' '^ProtectSystem=strict$' '^ProtectHome=yes$' '^ProtectKernelTunables=yes$' '^ProtectKernelModules=yes$' '^ProtectControlGroups=yes$' '^RestrictSUIDSGID=yes$' '^LockPersonality=yes$' '^UMask=0027$' '^TimeoutStopSec=1000$'; do
  has "$TEMPLATE_UNIT" "$h" "template unit hardening: $h"
done
lacks "$TEMPLATE_UNIT" '^Environment=.*(TOKEN|KEY|SECRET|PASSWORD|DATABASE_URL)' "template unit has no secrets in Environment="
lacks "$TEMPLATE_UNIT" '^User=root' "template unit does not run as root"
has "$LEGACY_UNIT" '^User=aidevrunner$' "legacy unit user preserved intact"
has "$LEGACY_UNIT" '^EnvironmentFile=/etc/aidevteam-runner/remote-worker\.env$' "legacy unit preserved intact"
has "$LEGACY_UNIT" '^ReadWritePaths=/srv/aidevteam-runner$' "legacy unit ReadWritePaths preserved"

# ---------- 2. per-org Linux username derivation (32-char limit) ----------
u_short="$(org_linux_user "acme-org")"
[ "$u_short" = "aidevrunner-acme-org" ] && [ "${#u_short}" -le 32 ] \
  && ok "org_linux_user maps short slug to aidevrunner-<slug> (${#u_short}<=32)" \
  || bad "org_linux_user short slug mismatch: $u_short"

u_20="$(org_linux_user "12345678901234567890")"
[ "$u_20" = "aidevrunner-12345678901234567890" ] && [ "${#u_20}" -eq 32 ] \
  && ok "org_linux_user keeps 20-char slug at exact 32-char boundary" \
  || bad "org_linux_user 20-char boundary mismatch: $u_20 (${#u_20})"

u_long1="$(org_linux_user "$LONG_SLUG")"
u_long2="$(org_linux_user "$LONG_SLUG_2")"
u_long1_again="$(org_linux_user "$LONG_SLUG")"
if [ "${#u_long1}" -le 32 ] && [[ "$u_long1" =~ ^adr-[a-z0-9-]+-[0-9a-f]{6}$ ]] && [ "$u_long1" = "$u_long1_again" ]; then
  ok "org_linux_user shortens 63-char slug deterministically to <=32 chars ($u_long1)"
else
  bad "org_linux_user long slug invalid: $u_long1 (len=${#u_long1})"
fi
if [ "$u_long1" != "$u_long2" ]; then
  ok "org_linux_user avoids collision for long slugs sharing 21-char prefix"
else
  bad "org_linux_user collided for distinct long slugs: $u_long1"
fi

u_hyphen="$(org_linux_user "aaaaaaaaaaaaaaaaaaa--bbbbbb")"
if [[ "$u_hyphen" =~ ^adr-aaaaaaaaaaaaaaaaaaa-[0-9a-f]{6}$ ]] && [ "${#u_hyphen}" -le 32 ]; then
  ok "org_linux_user strips trailing hyphen before hash ($u_hyphen)"
else
  bad "org_linux_user failed to strip trailing hyphen: $u_hyphen"
fi

# ---------- 3. add-org-runner.sh argument validation & dry-run ----------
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
rm -f "$SYSTEMD_DIR/aidevteam-remote-worker@.service"
: > "$STUB_LOG"
out="$(bash "$ADD_SCRIPT" --org acme-org --concurrency 2 --dry-run 2>&1)"; code=$?
if [ "$code" -eq 0 ] \
  && [ ! -d "$RUNNER_DATA/orgs/acme-org" ] \
  && [ ! -e "$RUNNER_ETC/orgs/acme-org.env" ] \
  && [ ! -e "$SYSTEMD_DIR/aidevteam-remote-worker@.service" ] \
  && [ ! -e "$SYSTEMD_DIR/aidevteam-remote-worker@acme-org.service.d/user.conf" ] \
  && ! grep -q "systemctl" "$STUB_LOG" \
  && grep -qF "DRY-RUN: useradd --system --no-create-home --shell /usr/sbin/nologin aidevrunner-acme-org" <<<"$out" \
  && grep -qF "User=aidevrunner-acme-org, Group=aidevrunner-acme-org" <<<"$out" \
  && grep -qF "install -m 0400 -o aidevrunner-acme-org -g aidevrunner-acme-org" <<<"$out" \
  && grep -qF "node packages/db/dist/admin-cli.js runner credential create acme-org runner-acme-org 90 <github_user_id> --max-concurrency 2" <<<"$out"; then
  ok "--dry-run creates nothing, skips systemctl, and prints per-org user + MO-04 admin-cli plan"
else
  bad "--dry-run left side effects or wrong output (code=$code)" "$out"
fi

# ---------- 4. provisioning, per-org user, long slug, idempotency, cap ----------
reset_state
out="$(bash "$ADD_SCRIPT" --org acme-org --concurrency 2 2>&1)"; code=$?
dropin_acme="$SYSTEMD_DIR/aidevteam-remote-worker@acme-org.service.d/user.conf"
if [ "$code" -eq 0 ] \
  && grep -qxF "aidevrunner-acme-org" "$FAKE_USERS_DB" \
  && grep -qF "useradd --system --no-create-home --shell /usr/sbin/nologin aidevrunner-acme-org" "$STUB_LOG" \
  && grep -qF "install -d -m 0750 -o aidevrunner-acme-org -g aidevrunner-acme-org" "$STUB_LOG" \
  && grep -qF "install -m 0640 -o root -g aidevrunner-acme-org" "$STUB_LOG" \
  && [ -d "$RUNNER_DATA/orgs/acme-org/repos" ] \
  && [ -d "$RUNNER_DATA/orgs/acme-org/worktrees" ] \
  && [ -f "$RUNNER_ETC/orgs/acme-org.env" ] \
  && [ -f "$SYSTEMD_DIR/aidevteam-remote-worker@.service" ] \
  && [ -f "$dropin_acme" ] \
  && grep -qxF "User=aidevrunner-acme-org" "$dropin_acme" \
  && grep -qxF "Group=aidevrunner-acme-org" "$dropin_acme" \
  && grep -qF "systemctl daemon-reload" "$STUB_LOG" \
  && ! grep -qF "systemctl enable" "$STUB_LOG" \
  && grep -qxF "WORKER_API_TOKEN_FILE=$RUNNER_ETC/orgs/acme-org.token" "$RUNNER_ETC/orgs/acme-org.env" \
  && grep -qxF "WORKER_LABEL=runner-acme-org" "$RUNNER_ETC/orgs/acme-org.env" \
  && grep -qxF "WORKER_CONCURRENCY=2" "$RUNNER_ETC/orgs/acme-org.env" \
  && grep -qxF "CODING_RUNNER_REPO_ROOT=$RUNNER_DATA/orgs/acme-org/repos" "$RUNNER_ETC/orgs/acme-org.env" \
  && grep -qxF "CODING_RUNNER_WORKTREE_ROOT=$RUNNER_DATA/orgs/acme-org/worktrees" "$RUNNER_ETC/orgs/acme-org.env" \
  && grep -qxF "WORKER_REMOTE_PUBLISH_ENABLED=false" "$RUNNER_ETC/orgs/acme-org.env"; then
  ok "provisions per-org user, drop-in user.conf, org dirs, unit template, and env without starting service"
else
  bad "provisioning failed (code=$code)" "$out"
fi

# Idempotency: re-run does not recreate user, does not overwrite env, normalizes existing token/env perms
printf '# custom kept line\nCONTROL_CENTER_URL=https://kept.example.invalid/api\nWORKER_CONCURRENCY=2\n' > "$RUNNER_ETC/orgs/acme-org.env"
printf '%s' "$MARKER" > "$RUNNER_ETC/orgs/acme-org.token"
: > "$STUB_LOG"
out="$(bash "$ADD_SCRIPT" --org acme-org --concurrency 1 2>&1)"; code=$?
if [ "$code" -eq 0 ] \
  && grep -qF "keep existing" <<<"$out" \
  && grep -qF "https://kept.example.invalid/api" "$RUNNER_ETC/orgs/acme-org.env" \
  && ! grep -qF "useradd" "$STUB_LOG" \
  && grep -qF "chown root:aidevrunner-acme-org $RUNNER_ETC/orgs/acme-org.env" "$STUB_LOG" \
  && grep -qF "chown aidevrunner-acme-org:aidevrunner-acme-org $RUNNER_ETC/orgs/acme-org.token" "$STUB_LOG"; then
  ok "re-run is idempotent: skips useradd, keeps env, normalizes env/token ownership, skips cap double-count"
else
  bad "idempotent re-run failed (code=$code)" "$out $(cat "$STUB_LOG")"
fi

# Long org slug (>20 chars) gets <=32-char user + matching drop-in
reset_state
out="$(bash "$ADD_SCRIPT" --org "$LONG_SLUG" --concurrency 1 2>&1)"; code=$?
dropin_long="$SYSTEMD_DIR/aidevteam-remote-worker@${LONG_SLUG}.service.d/user.conf"
if [ "$code" -eq 0 ] \
  && [ "${#u_long1}" -le 32 ] \
  && grep -qxF "$u_long1" "$FAKE_USERS_DB" \
  && [ -f "$dropin_long" ] \
  && grep -qxF "User=$u_long1" "$dropin_long" \
  && grep -qxF "Group=$u_long1" "$dropin_long"; then
  ok "provisions 63-char org slug with <=32-char user ($u_long1) and drop-in user.conf"
else
  bad "long slug provisioning failed (code=$code)" "$out"
fi

# Global cap enforcement: legacy (1) + acme-org (2) = 3 -> adding beta-org (1) fails at default cap 3
reset_state
bash "$ADD_SCRIPT" --org acme-org --concurrency 2 >/dev/null 2>&1
printf 'WORKER_CONCURRENCY=1\n' > "$RUNNER_ETC/remote-worker.env"
out="$(bash "$ADD_SCRIPT" --org beta-org --concurrency 1 2>&1)"; code=$?
if [ "$code" -ne 0 ] && grep -qF "exceeds global cap (3)" <<<"$out" && [ ! -e "$RUNNER_ETC/orgs/beta-org.env" ]; then
  ok "rejects adding org when legacy + org concurrency exceeds default global cap 3"
else
  bad "should reject when cap exceeded (code=$code)" "$out"
fi

# Raising --global-cap to 4 allows beta-org with its own user
out="$(bash "$ADD_SCRIPT" --org beta-org --concurrency 1 --global-cap 4 2>&1)"; code=$?
if [ "$code" -eq 0 ] && [ -f "$RUNNER_ETC/orgs/beta-org.env" ] && grep -qxF "aidevrunner-beta-org" "$FAKE_USERS_DB"; then
  ok "allows adding org when --global-cap 4 covers total concurrency"
else
  bad "--global-cap 4 should allow (code=$code)" "$out"
fi

# Static check: add-org-runner.sh never reads any token file
if grep -nE '(^|[[:space:]])(cat|source|grep|head|tail|cut|sha256sum|base64|xxd|od)[[:space:]][^#]*(token|TOKEN_PATH)' "$ADD_SCRIPT" | grep -v '^[0-9]\+:#' >/dev/null; then
  bad "add-org-runner.sh must never read token files"
else
  ok "add-org-runner.sh never reads token files"
fi

# ---------- 5. --remove does not delete data ----------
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

# ---------- 6. preflight.sh --org per-org user & cross-org checks ----------
reset_state
seed_org acme-org 1
seed_org beta-org 1
seed_org "$LONG_SLUG" 1
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 0 ] \
  && grep -qF "PREFLIGHT PASS" <<<"$out" \
  && grep -qF "per-org Linux user 'aidevrunner-acme-org' exists" <<<"$out" \
  && grep -qF "systemd drop-in sets User=aidevrunner-acme-org Group=aidevrunner-acme-org" <<<"$out" \
  && ! grep -qF "$MARKER" <<<"$out"; then
  ok "preflight --org passes for isolated orgs (including 63-char org) and never prints token"
else
  bad "preflight --org happy path failed (code=$code)" "$out"
fi

out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org "$LONG_SLUG" 2>&1)"; code=$?
if [ "$code" -eq 0 ] && grep -qF "per-org Linux user '$u_long1' exists" <<<"$out"; then
  ok "preflight --org verifies shortened Linux user for 63-char org slug"
else
  bad "preflight --org failed on 63-char org slug (code=$code)" "$out"
fi

# Invalid --org slug
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org "Bad_Org" 2>&1)"; code=$?
if [ "$code" -eq 2 ] && grep -qF -- "--org must match" <<<"$out"; then
  ok "preflight rejects invalid --org slug"
else
  bad "preflight should reject invalid --org slug (code=$code)" "$out"
fi

# Missing per-org Linux user
reset_state; seed_org acme-org 1
out="$(FAKE_MISSING_USER="aidevrunner-acme-org" bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "FAIL  per-org Linux user 'aidevrunner-acme-org' does not exist" <<<"$out"; then
  ok "preflight fails when per-org Linux user does not exist"
else
  bad "preflight should fail when per-org user is missing (code=$code)" "$out"
fi

# Missing drop-in user.conf
reset_state; seed_org acme-org 1
rm -f "$SYSTEMD_DIR/aidevteam-remote-worker@acme-org.service.d/user.conf"
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "FAIL  systemd drop-in missing" <<<"$out"; then
  ok "preflight fails when systemd drop-in user.conf is missing"
else
  bad "preflight should fail on missing drop-in (code=$code)" "$out"
fi

# Drop-in user.conf still uses shared aidevrunner
reset_state; seed_org acme-org 1
printf '[Service]\nUser=aidevrunner\nGroup=aidevrunner\n' > "$SYSTEMD_DIR/aidevteam-remote-worker@acme-org.service.d/user.conf"
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "FAIL  systemd drop-in sets User=aidevrunner" <<<"$out"; then
  ok "preflight fails when drop-in sets shared aidevrunner user"
else
  bad "preflight should fail when drop-in uses shared user (code=$code)" "$out"
fi

# Template unit still uses shared User=aidevrunner
reset_state; seed_org acme-org 1
sed -i 's/User=aidevrunner-%i/User=aidevrunner/' "$SYSTEMD_DIR/aidevteam-remote-worker@.service"
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "FAIL  template unit User=aidevrunner" <<<"$out"; then
  ok "preflight fails when template unit uses shared aidevrunner user"
else
  bad "preflight should fail when template unit uses shared user (code=$code)" "$out"
fi

# Token readable by group/other (0440 or 0404)
reset_state; seed_org acme-org 1
out="$(FAKE_STAT_MATCH="acme-org.token" FAKE_STAT_MODE="440" bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "FAIL  worker token file mode is 440, want 400 (no group/other access)" <<<"$out"; then
  ok "preflight fails when token file allows group read (0440)"
else
  bad "preflight should fail on 0440 token (code=$code)" "$out"
fi

# Token owned by another org user or shared aidevrunner
out="$(FAKE_STAT_MATCH="acme-org.token" FAKE_STAT_USER="aidevrunner-beta-org" bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "FAIL  worker token file owner is aidevrunner-beta-org, want aidevrunner-acme-org" <<<"$out"; then
  ok "preflight fails when token file is owned by another org user"
else
  bad "preflight should fail when token owned by another org (code=$code)" "$out"
fi

# Token group belongs to shared/other org
out="$(FAKE_STAT_MATCH="acme-org.token" FAKE_STAT_GROUP="aidevrunner" bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "FAIL  worker token file group is aidevrunner, want aidevrunner-acme-org" <<<"$out"; then
  ok "preflight fails when token file group is shared aidevrunner"
else
  bad "preflight should fail when token group is shared (code=$code)" "$out"
fi

# Env file world-readable (0644) or shared group
out="$(FAKE_STAT_MATCH="acme-org.env" FAKE_STAT_MODE="644" bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "FAIL  env file mode is 644, want 0640 (no other access)" <<<"$out"; then
  ok "preflight fails when env file is world-readable (0644)"
else
  bad "preflight should fail on 0644 env file (code=$code)" "$out"
fi
out="$(FAKE_STAT_MATCH="acme-org.env" FAKE_STAT_GROUP="aidevrunner" bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "FAIL  env file group is aidevrunner, want aidevrunner-acme-org" <<<"$out"; then
  ok "preflight fails when env file group is shared aidevrunner"
else
  bad "preflight should fail when env group is shared (code=$code)" "$out"
fi

# Missing org directory & wrong org directory mode/owner
reset_state; seed_org acme-org 1
rm -rf "$RUNNER_DATA/orgs/acme-org/worktrees"
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "FAIL  org directory missing" <<<"$out"; then
  ok "preflight fails when org worktrees directory is missing"
else
  bad "preflight should fail on missing org directory (code=$code)" "$out"
fi

reset_state; seed_org acme-org 1
out="$(FAKE_STAT_MATCH="orgs/acme-org" FAKE_STAT_MODE="755" FAKE_STAT_USER="aidevrunner" FAKE_STAT_GROUP="aidevrunner" bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "want 750 aidevrunner-acme-org:aidevrunner-acme-org" <<<"$out"; then
  ok "preflight fails on wrong org directory permissions/owner"
else
  bad "preflight should fail on wrong org dir perms (code=$code)" "$out"
fi

# World-writable or non-traversable parent directory
out="$(FAKE_STAT_MATCH="$RUNNER_DATA/orgs" FAKE_STAT_MODE="777" FAKE_STAT_USER="root" bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "is world-writable" <<<"$out"; then
  ok "preflight fails when parent orgs directory is world-writable"
else
  bad "preflight should fail on world-writable parent dir (code=$code)" "$out"
fi

# Cross-org checks: another org (beta-org) token readable or drop-in sharing user
reset_state; seed_org acme-org 1; seed_org beta-org 1
out="$(FAKE_STAT_MATCH="beta-org.token" FAKE_STAT_MODE="444" bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "org isolation violation: token" <<<"$out" && grep -qF "beta-org.token" <<<"$out"; then
  ok "preflight cross-org check catches another org token readable by other users"
else
  bad "preflight should catch other org token 0444 (code=$code)" "$out"
fi

reset_state; seed_org acme-org 1; seed_org beta-org 1
printf '[Service]\nUser=aidevrunner-acme-org\nGroup=aidevrunner-acme-org\n' > "$SYSTEMD_DIR/aidevteam-remote-worker@beta-org.service.d/user.conf"
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "org isolation violation:" <<<"$out" && grep -qF "share configured Linux user 'aidevrunner-acme-org'" <<<"$out"; then
  ok "preflight catches two orgs configured to share the same Linux user"
else
  bad "preflight should catch two orgs sharing Linux user (code=$code)" "$out"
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

# Two orgs sharing directory / token / label / exceeding cap
reset_state; seed_org acme-org 1; seed_org beta-org 1
sed -i "s|CODING_RUNNER_WORKTREE_ROOT=.*|CODING_RUNNER_WORKTREE_ROOT=$RUNNER_DATA/orgs/acme-org/worktrees|" "$RUNNER_ETC/orgs/beta-org.env"
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "org isolation violation" <<<"$out" && grep -qF "CODING_RUNNER_WORKTREE_ROOT" <<<"$out"; then
  ok "preflight catches two orgs sharing worktree directory"
else
  bad "preflight should catch shared directory (code=$code)" "$out"
fi

reset_state; seed_org acme-org 1; seed_org beta-org 1
sed -i "s|WORKER_API_TOKEN_FILE=.*|WORKER_API_TOKEN_FILE=$RUNNER_ETC/orgs/acme-org.token|" "$RUNNER_ETC/orgs/beta-org.env"
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "org isolation violation" <<<"$out" && grep -qF "WORKER_API_TOKEN_FILE" <<<"$out"; then
  ok "preflight catches two orgs sharing token file"
else
  bad "preflight should catch shared token file (code=$code)" "$out"
fi

reset_state; seed_org acme-org 1; seed_org beta-org 1
sed -i "s|WORKER_LABEL=.*|WORKER_LABEL=runner-acme-org|" "$RUNNER_ETC/orgs/beta-org.env"
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "org isolation violation" <<<"$out" && grep -qF "WORKER_LABEL" <<<"$out"; then
  ok "preflight catches two orgs sharing WORKER_LABEL"
else
  bad "preflight should catch shared label (code=$code)" "$out"
fi

reset_state; seed_org acme-org 2; seed_org beta-org 2
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org --global-cap 3 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "FAIL  total runner concurrency 4 exceeds global cap 3" <<<"$out"; then
  ok "preflight fails when total concurrency exceeds global cap"
else
  bad "preflight should fail when cap exceeded (code=$code)" "$out"
fi

# Host egress firewall checks use per-org UID (902 for aidevrunner-acme-org)
reset_state; seed_org acme-org 1
printf 'WORKER_REMOTE_PUBLISH_ENABLED=true\n' >> "$RUNNER_ETC/orgs/acme-org.env"
: > "$STUB_LOG"
out="$(FAKE_FW_V4_HOOK=missing bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "FAIL  host egress IPv4 firewall hook missing" <<<"$out" && grep -qF -- "--uid-owner 902" "$STUB_LOG"; then
  ok "preflight --org checks host egress firewall using per-org user UID"
else
  bad "preflight --org firewall UID check failed (code=$code)" "$out $(cat "$STUB_LOG")"
fi

# ---------- 7. measure-concurrency.sh (synthetic fixture only; VPS R-36 is NOT RUN) ----------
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