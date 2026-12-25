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
export SUBUID_FILE="$TMP/subuid"
export SUBGID_FILE="$TMP/subgid"
export USER_HOME_BASE="$TMP/home"
export LINGER_DIR="$TMP/linger"
export RUN_USER_DIR="$TMP/run_user"
export ROOTLESS_SETUPTOOL="dockerd-rootless-setuptool.sh"
export RUNSC_PATH="$BIN/runsc"
export STUB_LOG="$TMP/stubs.log"
export FAKE_USERS_DB="$TMP/users.db"
export FAKE_DOCKER_GRP_DB="$TMP/docker_grp.db"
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
if [ "$1" = "-nG" ] && [ $# -eq 2 ]; then
  target="$2"
  groups="$target"
  if [ -n "${FAKE_DOCKER_GROUP_USERS:-}" ] && [[ " $FAKE_DOCKER_GROUP_USERS " == *" $target "* ]]; then
    groups="$groups docker"
  elif [ -f "$FAKE_DOCKER_GRP_DB" ] && grep -qxF "$target" "$FAKE_DOCKER_GRP_DB"; then
    groups="$groups docker"
  fi
  echo "$groups"
  exit 0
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

cat > "$BIN/usermod" <<'EOF'
#!/usr/bin/env bash
echo "usermod $*" >> "$STUB_LOG"
exit 0
EOF

cat > "$BIN/gpasswd" <<'EOF'
#!/usr/bin/env bash
echo "gpasswd $*" >> "$STUB_LOG"
if [ "$1" = "-d" ] && [ "$3" = "docker" ] && [ -f "$FAKE_DOCKER_GRP_DB" ]; then
  grep -vxF "$2" "$FAKE_DOCKER_GRP_DB" > "$FAKE_DOCKER_GRP_DB.tmp" || true
  mv "$FAKE_DOCKER_GRP_DB.tmp" "$FAKE_DOCKER_GRP_DB"
fi
exit 0
EOF

cat > "$BIN/loginctl" <<'EOF'
#!/usr/bin/env bash
echo "loginctl $*" >> "$STUB_LOG"
if [ "$1" = "enable-linger" ] && [ $# -eq 2 ]; then
  mkdir -p "$LINGER_DIR"
  : > "$LINGER_DIR/$2"
fi
exit 0
EOF

cat > "$BIN/runuser" <<'EOF'
#!/usr/bin/env bash
echo "runuser $*" >> "$STUB_LOG"
while [ $# -gt 0 ]; do
  if [ "$1" = "--" ]; then
    shift
    break
  fi
  shift
done
if [ "$1" = "env" ]; then
  shift
  while [ $# -gt 0 ] && [[ "$1" == *=* ]]; do
    export "${1?}"
    shift
  done
fi
"$@"
EOF

cat > "$BIN/dockerd-rootless-setuptool.sh" <<'EOF'
#!/usr/bin/env bash
echo "dockerd-rootless-setuptool.sh $*" >> "$STUB_LOG"
mkdir -p "$HOME/.config/systemd/user"
printf '[Service]\nExecStart=/usr/bin/dockerd-rootless.sh\n' > "$HOME/.config/systemd/user/docker.service"
exit 0
EOF

cat > "$BIN/newuidmap" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
cp "$BIN/newuidmap" "$BIN/newgidmap"

cat > "$BIN/runsc" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF

cat > "$BIN/getent" <<'EOF'
#!/usr/bin/env bash
if [ "$1" = "group" ] && [ $# -eq 2 ]; then
  [ -f "$FAKE_USERS_DB" ] && grep -qxF "$2" "$FAKE_USERS_DB" && exit 0
  exit 2
fi
if [ "$1" = "passwd" ] && [ $# -eq 2 ]; then
  if [ -f "$FAKE_USERS_DB" ] && grep -qxF "$2" "$FAKE_USERS_DB"; then
    echo "$2:x:901:901::${USER_HOME_BASE}/$2:/usr/sbin/nologin"
    exit 0
  fi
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
if [ "$1" = "start" ] && [[ "$2" == user@*.service ]]; then
  uid="${2#user@}"; uid="${uid%.service}"
  mkdir -p "$RUN_USER_DIR/$uid"
  : > "$RUN_USER_DIR/$uid/docker.sock"
  exit 0
fi
if [ "$1" = "show" ]; then
  unit="$2"
  if [ -n "${FAKE_SYSTEMCTL_SHOW_FAIL:-}" ] && [ "$unit" = "$FAKE_SYSTEMCTL_SHOW_FAIL" ]; then
    exit 1
  fi
  if [ -n "${FAKE_SYSTEMCTL_SHOW_UNIT:-}" ] && [ "$unit" = "$FAKE_SYSTEMCTL_SHOW_UNIT" ] && [ -n "${FAKE_SYSTEMCTL_SHOW_OUT:-}" ]; then
    printf '%b\n' "$FAKE_SYSTEMCTL_SHOW_OUT"
    exit 0
  fi
  mem_max="" mem_high="" swap_max="" cpu_quota="" tasks_max=""
  if [ -d "$SYSTEMD_DIR/${unit}.d" ]; then
    for cf in "$SYSTEMD_DIR/${unit}.d/"*.conf; do
      [ -f "$cf" ] || continue
      while IFS= read -r ln || [ -n "$ln" ]; do
        ln="${ln%$'\r'}"
        case "$ln" in
          MemoryMax=*) mem_max="${ln#MemoryMax=}" ;;
          MemoryHigh=*) mem_high="${ln#MemoryHigh=}" ;;
          MemorySwapMax=*) swap_max="${ln#MemorySwapMax=}" ;;
          CPUQuota=*) cpu_quota="${ln#CPUQuota=}" ;;
          TasksMax=*) tasks_max="${ln#TasksMax=}" ;;
        esac
      done < "$cf"
    done
  fi
  to_bytes() {
    local v="$1"
    if [[ "$v" =~ ^([0-9]+)([KMGT]?)$ ]]; then
      local n="${BASH_REMATCH[1]}" u="${BASH_REMATCH[2]}"
      case "$u" in
        "") echo "$n" ;;
        K) echo $((n * 1024)) ;;
        M) echo $((n * 1048576)) ;;
        G) echo $((n * 1073741824)) ;;
        T) echo $((n * 1099511627776)) ;;
      esac
    else
      echo "infinity"
    fi
  }
  to_cpu_usec() {
    local v="$1"
    if [[ "$v" =~ ^([1-9][0-9]*)%$ ]]; then
      local pct="${BASH_REMATCH[1]}"
      awk -v p="$pct" 'BEGIN { printf "%.2fs\n", p / 100.0 }'
    else
      echo "infinity"
    fi
  }
  printf 'MemoryMax=%s\n' "$([ -n "$mem_max" ] && to_bytes "$mem_max" || echo "infinity")"
  printf 'MemoryHigh=%s\n' "$([ -n "$mem_high" ] && to_bytes "$mem_high" || echo "infinity")"
  printf 'MemorySwapMax=%s\n' "${swap_max:-infinity}"
  printf 'CPUQuotaPerSecUSec=%s\n' "$([ -n "$cpu_quota" ] && to_cpu_usec "$cpu_quota" || echo "infinity")"
  printf 'TasksMax=%s\n' "${tasks_max:-infinity}"
  exit 0
fi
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
echo "docker DOCKER_HOST=${DOCKER_HOST:-} $*" >> "$STUB_LOG"
if [ "$1" = "info" ]; then
  case "$3" in
    *Runtimes*) if [ -n "${FAKE_RUNTIMES+x}" ]; then echo "$FAKE_RUNTIMES"; else echo '{"runc":{},"runsc":{}}'; fi ;;
    *SecurityOptions*) if [ -n "${FAKE_SECOPTS+x}" ]; then echo "$FAKE_SECOPTS"; else echo '["name=seccomp,profile=builtin","name=rootless","name=cgroupns"]'; fi ;;
  esac
  exit 0
fi
if [ "$1" = "run" ]; then
  ep=""; prev=""
  for a in "$@"; do [ "$prev" = "--entrypoint" ] && ep="$a"; prev="$a"; done
  case "$ep" in
    dmesg) echo "[   0.000000] Starting gVisor..."; exit 0 ;;
    id)    echo 10001; exit 0 ;;
    touch) exit 1 ;;
    test)  exit 1 ;;
    node)  exit 1 ;;
  esac
  exit 125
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
  */user.conf|*/50-aidevteam-limits.conf)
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
  echo "-N AIDEV-RUNNER-HOST-OUT"
  if [ "${FAKE_FW_ALLOW_443:-0}" = "1" ]; then
    echo "-A AIDEV-RUNNER-HOST-OUT -p tcp -d 192.0.2.10 --dport 443 -m conntrack --ctstate NEW -j ACCEPT"
  fi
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
  rm -rf "$RUNNER_HOME" "$RUNNER_DATA" "$RUNNER_ETC" "$SYSTEMD_DIR" "$FAKE_USERS_DB" \
    "$FAKE_DOCKER_GRP_DB" "$SUBUID_FILE" "$SUBGID_FILE" "$USER_HOME_BASE" "$LINGER_DIR" "$RUN_USER_DIR"
  mkdir -p "$RUNNER_HOME/current/app/dist" "$RUNNER_DATA/orgs" "$RUNNER_ETC/orgs" "$SYSTEMD_DIR" \
    "$USER_HOME_BASE" "$LINGER_DIR" "$RUN_USER_DIR"
  printf 'aidevrunner\n' > "$FAKE_USERS_DB"
  : > "$FAKE_DOCKER_GRP_DB"
  : > "$SUBUID_FILE"
  : > "$SUBGID_FILE"
  printf '#!/usr/bin/env bash\necho v24.22.3\n' > "$RUNNER_HOME/current/node"
  chmod +x "$RUNNER_HOME/current/node"
  : > "$RUNNER_HOME/current/app/dist/remote-worker-main.js"
  cp "$TEMPLATE_UNIT" "$SYSTEMD_DIR/aidevteam-remote-worker@.service"
  : > "$STUB_LOG"
}

seed_org() {
  local org="$1" conc="${2:-1}" label="${3:-runner-$1}"
  local org_user org_uid sub_start
  org_user="$(org_linux_user "$org")"
  if ! grep -qxF "$org_user" "$FAKE_USERS_DB" 2>/dev/null; then
    printf '%s\n' "$org_user" >> "$FAKE_USERS_DB"
  fi
  org_uid="$(id -u "$org_user")"
  if ! grep -q "^${org_user}:" "$SUBUID_FILE" 2>/dev/null; then
    local existing_cnt
    existing_cnt="$(wc -l < "$SUBUID_FILE" | tr -d '[:space:]')"
    sub_start=$((200000 + existing_cnt * 65536))
    printf '%s:%s:65536\n' "$org_user" "$sub_start" >> "$SUBUID_FILE"
    printf '%s:%s:65536\n' "$org_user" "$sub_start" >> "$SUBGID_FILE"
  fi
  : > "$LINGER_DIR/$org_user"
  mkdir -p "$RUN_USER_DIR/$org_uid" "$USER_HOME_BASE/$org_user/.config/docker" "$USER_HOME_BASE/$org_user/.config/systemd/user"
  : > "$RUN_USER_DIR/$org_uid/docker.sock"
  mkdir -p "$RUNNER_DATA/orgs/$org/repos" "$RUNNER_DATA/orgs/$org/worktrees" "$RUNNER_ETC/orgs" \
    "$SYSTEMD_DIR/aidevteam-remote-worker@${org}.service.d" \
    "$SYSTEMD_DIR/user-${org_uid}.slice.d"
  printf '%s' "$MARKER" > "$RUNNER_ETC/orgs/$org.token"
  cat > "$SYSTEMD_DIR/user-${org_uid}.slice.d/50-aidevteam-limits.conf" <<EOF
[Slice]
MemoryHigh=3G
MemoryMax=4G
MemorySwapMax=0
CPUQuota=200%
TasksMax=1024
EOF
  cat > "$SYSTEMD_DIR/aidevteam-remote-worker@${org}.service.d/user.conf" <<EOF
[Unit]
After=user@${org_uid}.service
Requires=user@${org_uid}.service

[Service]
User=${org_user}
Group=${org_user}
Environment=DOCKER_HOST=unix:///run/user/${org_uid}/docker.sock
BindPaths=/run/user/${org_uid}
ReadWritePaths=/run/user/${org_uid}
MemoryHigh=768M
MemoryMax=1G
MemorySwapMax=0
CPUQuota=100%
TasksMax=256
EOF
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
lacks "$TEMPLATE_UNIT" '^SupplementaryGroups=.*\bdocker\b' "template unit has no SupplementaryGroups=docker"
lacks "$TEMPLATE_UNIT" '^(After|Requires)=.*\bdocker\.service\b' "template unit does not depend on system docker.service"
has "$TEMPLATE_UNIT" '^ProtectHome=tmpfs$' "template unit sets ProtectHome=tmpfs for drop-in rootless socket bind"
lacks "$TEMPLATE_UNIT" '^ProtectHome=(yes|true)$' "template unit does not set ProtectHome=yes"
for h in '^NoNewPrivileges=yes$' '^PrivateTmp=yes$' '^ProtectSystem=strict$' '^ProtectKernelTunables=yes$' '^ProtectKernelModules=yes$' '^ProtectControlGroups=yes$' '^RestrictSUIDSGID=yes$' '^LockPersonality=yes$' '^UMask=0027$' '^TimeoutStopSec=1000$'; do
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
  && ! grep -q "aidevrunner-acme-org" "$SUBUID_FILE" \
  && [ ! -e "$SYSTEMD_DIR/user-<uid>.slice.d/50-aidevteam-limits.conf" ] \
  && grep -qF "DRY-RUN: useradd --system --create-home --home-dir $USER_HOME_BASE/aidevrunner-acme-org --shell /usr/sbin/nologin aidevrunner-acme-org" <<<"$out" \
  && grep -qF "DRY-RUN: append 'aidevrunner-acme-org:200000:65536' to $SUBUID_FILE" <<<"$out" \
  && grep -qF "DRY-RUN: loginctl enable-linger aidevrunner-acme-org" <<<"$out" \
  && grep -qF "50-aidevteam-limits.conf" <<<"$out" \
  && grep -qF "MemoryMax=4G" <<<"$out" \
  && grep -qF "MemorySwapMax=0" <<<"$out" \
  && grep -qF "CPUQuota=200%" <<<"$out" \
  && grep -qF "TasksMax=1024" <<<"$out" \
  && grep -qF "DOCKER_HOST=unix:///run/user/<uid>/docker.sock" <<<"$out" \
  && grep -qF "User=aidevrunner-acme-org, Group=aidevrunner-acme-org" <<<"$out" \
  && grep -qF "install -m 0400 -o aidevrunner-acme-org -g aidevrunner-acme-org" <<<"$out" \
  && grep -qF "node packages/db/dist/admin-cli.js runner credential create acme-org runner-acme-org 90 <github_user_id> --max-concurrency 2" <<<"$out"; then
  ok "--dry-run creates nothing, skips systemctl, and prints rootless + resource-limits + MO-04 admin-cli plan"
else
  bad "--dry-run left side effects or wrong output (code=$code)" "$out"
fi

# ---------- 4. provisioning, per-org user, rootless daemon, subuid non-overlap, long slug, idempotency, cap ----------
reset_state
printf 'dockremap:100000:65536\notheruser:200000:65536\n' > "$SUBUID_FILE"
printf 'dockremap:100000:65536\notheruser:200000:65536\n' > "$SUBGID_FILE"
out="$(bash "$ADD_SCRIPT" --org acme-org --concurrency 2 2>&1)"; code=$?
dropin_acme="$SYSTEMD_DIR/aidevteam-remote-worker@acme-org.service.d/user.conf"
acme_uid="$(id -u aidevrunner-acme-org 2>/dev/null || echo '')"
acme_djson="$USER_HOME_BASE/aidevrunner-acme-org/.config/docker/daemon.json"
if [ "$code" -eq 0 ] \
  && grep -qxF "aidevrunner-acme-org" "$FAKE_USERS_DB" \
  && grep -qF "useradd --system --create-home --home-dir $USER_HOME_BASE/aidevrunner-acme-org --shell /usr/sbin/nologin aidevrunner-acme-org" "$STUB_LOG" \
  && grep -qxF "aidevrunner-acme-org:265536:65536" "$SUBUID_FILE" \
  && grep -qxF "aidevrunner-acme-org:265536:65536" "$SUBGID_FILE" \
  && [ -f "$LINGER_DIR/aidevrunner-acme-org" ] \
  && grep -qF "loginctl enable-linger aidevrunner-acme-org" "$STUB_LOG" \
  && grep -qF "dockerd-rootless-setuptool.sh install --force" "$STUB_LOG" \
  && [ -f "$USER_HOME_BASE/aidevrunner-acme-org/.config/systemd/user/docker.service" ] \
  && [ -f "$acme_djson" ] \
  && grep -qF '"runsc"' "$acme_djson" \
  && grep -qF '"--ignore-cgroups"' "$acme_djson" \
  && grep -qF '"--host-uds=open"' "$acme_djson" \
  && grep -qxF "SDK_AGENT_NETWORK=none" "$RUNNER_ETC/orgs/acme-org.env" \
  && grep -qxF "SDK_AGENT_RELAY_SOCKET_DIR=/run/user/${acme_uid}/sdk-relay" "$RUNNER_ETC/orgs/acme-org.env" \
  && grep -qxF "SDK_AGENT_RELAY_PORT=18080" "$RUNNER_ETC/orgs/acme-org.env" \
  && grep -qF "install -d -m 0750 -o aidevrunner-acme-org -g aidevrunner-acme-org" "$STUB_LOG" \
  && grep -qF "install -m 0640 -o root -g aidevrunner-acme-org" "$STUB_LOG" \
  && [ -d "$RUNNER_DATA/orgs/acme-org/repos" ] \
  && [ -d "$RUNNER_DATA/orgs/acme-org/worktrees" ] \
  && [ -f "$RUNNER_ETC/orgs/acme-org.env" ] \
  && [ -f "$SYSTEMD_DIR/aidevteam-remote-worker@.service" ] \
  && [ -f "$dropin_acme" ] \
  && grep -qxF "User=aidevrunner-acme-org" "$dropin_acme" \
  && grep -qxF "Group=aidevrunner-acme-org" "$dropin_acme" \
  && grep -qxF "Environment=DOCKER_HOST=unix:///run/user/${acme_uid}/docker.sock" "$dropin_acme" \
  && grep -qxF "BindPaths=/run/user/${acme_uid}" "$dropin_acme" \
  && grep -qxF "ReadWritePaths=/run/user/${acme_uid}" "$dropin_acme" \
  && grep -qxF "After=user@${acme_uid}.service" "$dropin_acme" \
  && grep -qxF "Requires=user@${acme_uid}.service" "$dropin_acme" \
  && ! grep -qF "SupplementaryGroups=docker" "$dropin_acme" \
  && grep -qF "systemctl daemon-reload" "$STUB_LOG" \
  && ! grep -qF "systemctl enable aidevteam" "$STUB_LOG" \
  && grep -qxF "WORKER_API_TOKEN_FILE=$RUNNER_ETC/orgs/acme-org.token" "$RUNNER_ETC/orgs/acme-org.env" \
  && grep -qxF "WORKER_LABEL=runner-acme-org" "$RUNNER_ETC/orgs/acme-org.env" \
  && grep -qxF "WORKER_CONCURRENCY=2" "$RUNNER_ETC/orgs/acme-org.env" \
  && grep -qxF "CODING_RUNNER_REPO_ROOT=$RUNNER_DATA/orgs/acme-org/repos" "$RUNNER_ETC/orgs/acme-org.env" \
  && grep -qxF "CODING_RUNNER_WORKTREE_ROOT=$RUNNER_DATA/orgs/acme-org/worktrees" "$RUNNER_ETC/orgs/acme-org.env" \
  && grep -qxF "WORKER_REMOTE_PUBLISH_ENABLED=false" "$RUNNER_ETC/orgs/acme-org.env" \
  && [ -f "$SYSTEMD_DIR/user-${acme_uid}.slice.d/50-aidevteam-limits.conf" ] \
  && grep -qxF "[Slice]" "$SYSTEMD_DIR/user-${acme_uid}.slice.d/50-aidevteam-limits.conf" \
  && grep -qxF "MemoryHigh=3G" "$SYSTEMD_DIR/user-${acme_uid}.slice.d/50-aidevteam-limits.conf" \
  && grep -qxF "MemoryMax=4G" "$SYSTEMD_DIR/user-${acme_uid}.slice.d/50-aidevteam-limits.conf" \
  && grep -qxF "MemorySwapMax=0" "$SYSTEMD_DIR/user-${acme_uid}.slice.d/50-aidevteam-limits.conf" \
  && grep -qxF "CPUQuota=200%" "$SYSTEMD_DIR/user-${acme_uid}.slice.d/50-aidevteam-limits.conf" \
  && grep -qxF "TasksMax=1024" "$SYSTEMD_DIR/user-${acme_uid}.slice.d/50-aidevteam-limits.conf" \
  && grep -qxF "MemoryHigh=768M" "$dropin_acme" \
  && grep -qxF "MemoryMax=1G" "$dropin_acme" \
  && grep -qxF "MemorySwapMax=0" "$dropin_acme" \
  && grep -qxF "CPUQuota=100%" "$dropin_acme" \
  && grep -qxF "TasksMax=256" "$dropin_acme"; then
  ok "provisions per-org user, non-overlapping subuid/subgid, linger, rootless daemon+runsc, slice/worker limits, drop-in DOCKER_HOST, and env"
else
  bad "provisioning failed (code=$code)" "$out $(cat "$STUB_LOG")"
fi

# Re-running add-org-runner.sh keeps slice and worker drop-in contents identical (idempotent)
slice_acme="$SYSTEMD_DIR/user-${acme_uid}.slice.d/50-aidevteam-limits.conf"
slice_before="$(cat "$slice_acme")"
dropin_before="$(cat "$dropin_acme")"
out="$(bash "$ADD_SCRIPT" --org acme-org --concurrency 2 2>&1)"; code=$?
if [ "$code" -eq 0 ] \
  && [ "$(cat "$slice_acme")" = "$slice_before" ] \
  && [ "$(cat "$dropin_acme")" = "$dropin_before" ]; then
  ok "re-running add-org-runner.sh keeps slice and worker drop-in contents identical (idempotent)"
else
  bad "re-run changed drop-in contents (code=$code)" "$out"
fi

# Provision second org (beta-org) -> gets next non-overlapping range 331072:65536
out="$(bash "$ADD_SCRIPT" --org beta-org --concurrency 1 2>&1)"; code=$?
if [ "$code" -eq 0 ] \
  && grep -qxF "aidevrunner-beta-org:331072:65536" "$SUBUID_FILE" \
  && grep -qxF "aidevrunner-beta-org:331072:65536" "$SUBGID_FILE"; then
  ok "allocates non-overlapping subuid/subgid ranges across orgs (265536 vs 331072)"
else
  bad "second org subuid/subgid allocation failed (code=$code)" "$out $(cat "$SUBUID_FILE")"
fi

# Idempotency + MO-10b migration: user already exists and is in 'docker' group -> gpasswd -d removes docker group,
# keeps existing env, keeps subuid/subgid without duplicating lines, skips useradd & setuptool re-run
printf 'aidevrunner-acme-org\n' >> "$FAKE_DOCKER_GRP_DB"
printf '# custom kept line\nCONTROL_CENTER_URL=https://kept.example.invalid/api\nWORKER_CONCURRENCY=2\n' > "$RUNNER_ETC/orgs/acme-org.env"
printf '%s' "$MARKER" > "$RUNNER_ETC/orgs/acme-org.token"
: > "$STUB_LOG"
out="$(bash "$ADD_SCRIPT" --org acme-org --concurrency 1 2>&1)"; code=$?
subuid_matches="$(grep -c '^aidevrunner-acme-org:' "$SUBUID_FILE" || true)"
if [ "$code" -eq 0 ] \
  && grep -qF "keep existing" <<<"$out" \
  && grep -qF "https://kept.example.invalid/api" "$RUNNER_ETC/orgs/acme-org.env" \
  && ! grep -qF "useradd" "$STUB_LOG" \
  && ! grep -qF "dockerd-rootless-setuptool.sh" "$STUB_LOG" \
  && grep -qF "gpasswd -d aidevrunner-acme-org docker" "$STUB_LOG" \
  && ! grep -qxF "aidevrunner-acme-org" "$FAKE_DOCKER_GRP_DB" \
  && [ "$subuid_matches" -eq 1 ] \
  && grep -qF "chown root:aidevrunner-acme-org $RUNNER_ETC/orgs/acme-org.env" "$STUB_LOG" \
  && grep -qF "chown aidevrunner-acme-org:aidevrunner-acme-org $RUNNER_ETC/orgs/acme-org.token" "$STUB_LOG"; then
  ok "re-run is idempotent and migrates MO-10b user: removes docker group, keeps env/subuid/rootless unit"
else
  bad "idempotent re-run failed (code=$code)" "$out $(cat "$STUB_LOG")"
fi

# Custom limits via CLI flags and env vars + VPS_MEMORY_BUDGET enforcement + invalid format rejection
reset_state
out="$(ORG_MEMORY_MAX=2G ORG_CPU_QUOTA=150% ORG_TASKS_MAX=512 WORKER_MEMORY_MAX=512M bash "$ADD_SCRIPT" --org acme-org --worker-cpu-quota 75% --worker-tasks-max 128 2>&1)"; code=$?
acme_uid="$(id -u aidevrunner-acme-org 2>/dev/null || echo '')"
slice_acme="$SYSTEMD_DIR/user-${acme_uid}.slice.d/50-aidevteam-limits.conf"
dropin_acme="$SYSTEMD_DIR/aidevteam-remote-worker@acme-org.service.d/user.conf"
if [ "$code" -eq 0 ] \
  && grep -qxF "MemoryMax=2G" "$slice_acme" \
  && grep -qxF "MemoryHigh=1536M" "$slice_acme" \
  && grep -qxF "MemorySwapMax=0" "$slice_acme" \
  && grep -qxF "CPUQuota=150%" "$slice_acme" \
  && grep -qxF "TasksMax=512" "$slice_acme" \
  && grep -qxF "MemoryMax=512M" "$dropin_acme" \
  && grep -qxF "MemoryHigh=384M" "$dropin_acme" \
  && grep -qxF "CPUQuota=75%" "$dropin_acme" \
  && grep -qxF "TasksMax=128" "$dropin_acme"; then
  ok "applies custom slice and worker limits from env vars and CLI flags"
else
  bad "custom resource limits failed (code=$code)" "$out"
fi

# Re-running existing org against tight VPS_MEMORY_BUDGET=2G succeeds (does not double-count self)
out="$(VPS_MEMORY_BUDGET=2G ORG_MEMORY_MAX=2G bash "$ADD_SCRIPT" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 0 ]; then
  ok "re-running existing org within VPS_MEMORY_BUDGET does not double-count itself"
else
  bad "re-running existing org should not double-count against VPS_MEMORY_BUDGET (code=$code)" "$out"
fi

# Adding second org exceeding VPS_MEMORY_BUDGET is rejected without writing files
out="$(VPS_MEMORY_BUDGET=3G ORG_MEMORY_MAX=2G bash "$ADD_SCRIPT" --org beta-org 2>&1)"; code=$?
if [ "$code" -ne 0 ] \
  && grep -qF "exceeds VPS memory budget" <<<"$out" \
  && [ ! -e "$RUNNER_ETC/orgs/beta-org.env" ] \
  && ! grep -qxF "aidevrunner-beta-org" "$FAKE_USERS_DB"; then
  ok "rejects adding org when total MemoryMax exceeds VPS_MEMORY_BUDGET and writes no files"
else
  bad "should reject when VPS_MEMORY_BUDGET exceeded (code=$code)" "$out"
fi

# Raising VPS_MEMORY_BUDGET allows adding beta-org
out="$(bash "$ADD_SCRIPT" --org beta-org --org-memory-max 2G --vps-memory-budget 4G 2>&1)"; code=$?
if [ "$code" -eq 0 ] && [ -f "$RUNNER_ETC/orgs/beta-org.env" ]; then
  ok "allows adding second org when --vps-memory-budget 4G covers combined MemoryMax"
else
  bad "--vps-memory-budget 4G should allow second org (code=$code)" "$out"
fi

# Invalid resource limit formats fail before creating any files
for bad_case in \
  "ORG_MEMORY_MAX=2GB" \
  "ORG_MEMORY_MAX=2g" \
  "ORG_MEMORY_MAX=0" \
  "ORG_MEMORY_MAX=infinity" \
  "ORG_MEMORY_HIGH=5G" \
  "ORG_CPU_QUOTA=150" \
  "ORG_CPU_QUOTA=0%" \
  "ORG_TASKS_MAX=0" \
  "ORG_TASKS_MAX=abc" \
  "WORKER_MEMORY_MAX=bad" \
  "WORKER_MEMORY_HIGH=2G" \
  "WORKER_CPU_QUOTA=abc%" \
  "WORKER_TASKS_MAX=0" \
  "VPS_MEMORY_BUDGET=0"; do
  k="${bad_case%%=*}"
  v="${bad_case#*=}"
  out="$(env "$k=$v" bash "$ADD_SCRIPT" --org badlim-org 2>&1)"; code=$?
  if [ "$code" -eq 2 ] && [ ! -e "$RUNNER_ETC/orgs/badlim-org.env" ] && ! grep -qxF "aidevrunner-badlim-org" "$FAKE_USERS_DB"; then
    ok "rejects invalid $bad_case without writing files"
  else
    bad "should reject invalid $bad_case (code=$code)" "$out"
  fi
done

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
acme_uid="$(id -u aidevrunner-acme-org)"
: > "$STUB_LOG"
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 0 ] \
  && grep -qF "PREFLIGHT PASS" <<<"$out" \
  && grep -qF "per-org Linux user 'aidevrunner-acme-org' exists" <<<"$out" \
  && grep -qF "per-org user 'aidevrunner-acme-org' is not in the 'docker' group" <<<"$out" \
  && grep -qF "rootless docker (aidevrunner-acme-org) has the runsc runtime" <<<"$out" \
  && grep -qF "DOCKER_HOST=unix://$RUN_USER_DIR/${acme_uid}/docker.sock" "$STUB_LOG" \
  && grep -qF "systemd drop-in sets User=aidevrunner-acme-org Group=aidevrunner-acme-org" <<<"$out" \
  && grep -qF "PASS  slice user-${acme_uid}.slice drop-in sets MemoryHigh/MemoryMax/MemorySwapMax=0/CPUQuota/TasksMax" <<<"$out" \
  && grep -qF "PASS  systemctl show user-${acme_uid}.slice enforces non-infinity limits" <<<"$out" \
  && grep -qF "PASS  systemctl show aidevteam-remote-worker@acme-org.service enforces non-infinity limits" <<<"$out" \
  && ! grep -qF "$MARKER" <<<"$out"; then
  ok "preflight --org passes for rootless isolated orgs + resource limits (including 63-char org) and queries org DOCKER_HOST"
else
  bad "preflight --org happy path failed (code=$code)" "$out"
fi

out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org "$LONG_SLUG" 2>&1)"; code=$?
if [ "$code" -eq 0 ] && grep -qF "per-org Linux user '$u_long1' exists" <<<"$out"; then
  ok "preflight --org verifies shortened Linux user for 63-char org slug"
else
  bad "preflight --org failed on 63-char org slug (code=$code)" "$out"
fi

# MO-10e preflight resource limit negative checks
# a) Missing slice drop-in 50-aidevteam-limits.conf
reset_state; seed_org acme-org 1
acme_uid="$(id -u aidevrunner-acme-org)"
rm -f "$SYSTEMD_DIR/user-${acme_uid}.slice.d/50-aidevteam-limits.conf"
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "FAIL  slice limits drop-in missing" <<<"$out"; then
  ok "preflight fails when slice limits drop-in is missing"
else
  bad "preflight should fail when slice limits drop-in is missing (code=$code)" "$out"
fi

# b) MemoryMax removed from slice drop-in -> drop-in check & systemctl show both fail
reset_state; seed_org acme-org 1
acme_uid="$(id -u aidevrunner-acme-org)"
sed -i '/^MemoryMax=/d' "$SYSTEMD_DIR/user-${acme_uid}.slice.d/50-aidevteam-limits.conf"
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] \
  && grep -qF "FAIL  slice user-${acme_uid}.slice drop-in missing or infinity resource limit(s): MemoryMax" <<<"$out" \
  && grep -qF "FAIL  systemctl show user-${acme_uid}.slice has unset/infinity resource limits: MemoryMax=infinity" <<<"$out"; then
  ok "preflight fails when MemoryMax is removed from slice drop-in"
else
  bad "preflight should fail when MemoryMax removed from slice drop-in (code=$code)" "$out"
fi

# c) MemoryMax removed from worker user.conf -> worker drop-in & systemctl show fail
reset_state; seed_org acme-org 1
sed -i '/^MemoryMax=/d' "$SYSTEMD_DIR/aidevteam-remote-worker@acme-org.service.d/user.conf"
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] \
  && grep -qF "FAIL  worker aidevteam-remote-worker@acme-org.service drop-in missing or infinity resource limit(s): MemoryMax" <<<"$out" \
  && grep -qF "FAIL  systemctl show aidevteam-remote-worker@acme-org.service has unset/infinity resource limits: MemoryMax=infinity" <<<"$out"; then
  ok "preflight fails when MemoryMax is removed from worker drop-in"
else
  bad "preflight should fail when MemoryMax removed from worker drop-in (code=$code)" "$out"
fi

# d) systemctl show reports infinity even if drop-in exists on disk (e.g. daemon-reload not run)
reset_state; seed_org acme-org 1
acme_uid="$(id -u aidevrunner-acme-org)"
out="$(FAKE_SYSTEMCTL_SHOW_UNIT="user-${acme_uid}.slice" FAKE_SYSTEMCTL_SHOW_OUT="MemoryMax=infinity\nMemoryHigh=3221225472\nMemorySwapMax=0\nCPUQuotaPerSecUSec=infinity\nTasksMax=infinity" bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "FAIL  systemctl show user-${acme_uid}.slice has unset/infinity resource limits" <<<"$out"; then
  ok "preflight fails when systemctl show reports infinity for slice limits"
else
  bad "preflight should fail when systemctl show reports infinity (code=$code)" "$out"
fi

# e) MemorySwapMax != 0 (e.g. infinity) -> FAIL
out="$(FAKE_SYSTEMCTL_SHOW_UNIT="user-${acme_uid}.slice" FAKE_SYSTEMCTL_SHOW_OUT="MemoryMax=4294967296\nMemoryHigh=3221225472\nMemorySwapMax=infinity\nCPUQuotaPerSecUSec=2.00s\nTasksMax=1024" bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "MemorySwapMax=infinity" <<<"$out"; then
  ok "preflight fails when systemctl show reports MemorySwapMax=infinity"
else
  bad "preflight should fail when MemorySwapMax=infinity (code=$code)" "$out"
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

# MO-10d rootless negative checks
# 1. Per-org user still belongs to docker group
reset_state; seed_org acme-org 1
out="$(FAKE_DOCKER_GROUP_USERS="aidevrunner-acme-org" bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "must NOT belong to the 'docker' group" <<<"$out"; then
  ok "preflight fails when per-org user still belongs to docker group"
else
  bad "preflight should fail when user is in docker group (code=$code)" "$out"
fi

# 2. Template unit still has SupplementaryGroups=docker
reset_state; seed_org acme-org 1
printf 'SupplementaryGroups=docker\n' >> "$SYSTEMD_DIR/aidevteam-remote-worker@.service"
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "FAIL  template unit must not set SupplementaryGroups=docker" <<<"$out"; then
  ok "preflight fails when template unit sets SupplementaryGroups=docker"
else
  bad "preflight should fail when template sets SupplementaryGroups=docker (code=$code)" "$out"
fi

# 3. Template unit still uses ProtectHome=yes (blocks /run/user/<uid>/docker.sock)
reset_state; seed_org acme-org 1
sed -i 's/ProtectHome=tmpfs/ProtectHome=yes/' "$SYSTEMD_DIR/aidevteam-remote-worker@.service"
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "blocks /run/user/<uid>/docker.sock" <<<"$out"; then
  ok "preflight fails when template unit uses ProtectHome=yes"
else
  bad "preflight should fail when template uses ProtectHome=yes (code=$code)" "$out"
fi

# 4. Drop-in uses %U instead of numeric UID for DOCKER_HOST
reset_state; seed_org acme-org 1
sed -i 's|Environment=DOCKER_HOST=.*|Environment=DOCKER_HOST=unix:///run/user/%U/docker.sock|' "$SYSTEMD_DIR/aidevteam-remote-worker@acme-org.service.d/user.conf"
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "systemd drop-in missing Environment=DOCKER_HOST=unix:///run/user/" <<<"$out"; then
  ok "preflight fails when drop-in uses %U or wrong DOCKER_HOST"
else
  bad "preflight should fail on %U DOCKER_HOST (code=$code)" "$out"
fi

# 5. Linger missing
reset_state; seed_org acme-org 1
rm -f "$LINGER_DIR/aidevrunner-acme-org"
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "FAIL  systemd lingering missing for aidevrunner-acme-org" <<<"$out"; then
  ok "preflight fails when systemd lingering is missing"
else
  bad "preflight should fail when lingering is missing (code=$code)" "$out"
fi

# 6. Overlapping subuid ranges
reset_state; seed_org acme-org 1; seed_org beta-org 1
sed -i 's/^aidevrunner-beta-org:.*/aidevrunner-beta-org:230000:65536/' "$SUBUID_FILE"
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "subuid range for aidevrunner-acme-org overlaps another entry" <<<"$out"; then
  ok "preflight fails when org subuid ranges overlap"
else
  bad "preflight should fail on overlapping subuid ranges (code=$code)" "$out"
fi

# 7. Rootless docker socket missing or daemon not rootless
reset_state; seed_org acme-org 1
acme_uid="$(id -u aidevrunner-acme-org)"
rm -f "$RUN_USER_DIR/$acme_uid/docker.sock"
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "FAIL  rootless docker socket missing" <<<"$out"; then
  ok "preflight fails when rootless docker socket is missing"
else
  bad "preflight should fail when rootless socket missing (code=$code)" "$out"
fi

reset_state; seed_org acme-org 1
out="$(FAKE_SECOPTS='["name=seccomp,profile=builtin"]' bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "not running in rootless mode" <<<"$out"; then
  ok "preflight fails when docker daemon is not running in rootless mode"
else
  bad "preflight should fail when daemon lacks rootless mode (code=$code)" "$out"
fi

# 8. Host egress firewall + sandbox checks tcp/443 for rootless image pulls (never prints allowlist IPs)
reset_state; seed_org acme-org 1
sed -i 's/CODING_TEST_SANDBOX_ENABLED=false/CODING_TEST_SANDBOX_ENABLED=true/' "$RUNNER_ETC/orgs/acme-org.env"
sed -i 's/CODING_TEST_USERNS_UID_BASE=/CODING_TEST_USERNS_UID_BASE=199999/' "$RUNNER_ETC/orgs/acme-org.env"
TEST_IMG="ghcr.io/example-org/aidevteam-runner@sha256:$(printf 'b%.0s' {1..64})"
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org --test-image "$TEST_IMG" 2>&1)"; code=$?
if [ "$code" -eq 0 ] && grep -qF "WARN  host egress IPv4 chain has no tcp/443 rule" <<<"$out"; then
  ok "preflight --org warns when sandbox enabled and egress chain lacks tcp/443 for rootless pulls"
else
  bad "preflight --org should warn when tcp/443 rule missing (code=$code)" "$out"
fi
out="$(FAKE_FW_ALLOW_443=1 bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org --test-image "$TEST_IMG" 2>&1)"; code=$?
if [ "$code" -eq 0 ] && grep -qF "PASS  host egress IPv4 chain includes tcp/443 rule" <<<"$out" && ! grep -qF "192.0.2.10" <<<"$out"; then
  ok "preflight --org passes tcp/443 egress check without printing allowlist IP"
else
  bad "preflight --org tcp/443 egress check failed (code=$code)" "$out"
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

# ---------- 6b. SDK-2d private network (--network none + UDS relay + --host-uds=open) ----------
# add-org-runner.sh upgrades an existing MO-10d daemon.json lacking --host-uds=open idempotently
reset_state; seed_org acme-org 1
acme_uid="$(id -u aidevrunner-acme-org)"
acme_djson="$USER_HOME_BASE/aidevrunner-acme-org/.config/docker/daemon.json"
cat > "$acme_djson" <<'EOF'
{
  "runtimes": {
    "runsc": {
      "path": "/usr/bin/runsc",
      "runtimeArgs": [
        "--ignore-cgroups"
      ]
    }
  }
}
EOF
out="$(bash "$ADD_SCRIPT" --org acme-org --dry-run 2>&1)"; code=$?
if [ "$code" -eq 0 ] && grep -qF "DRY-RUN: update $acme_djson to add --host-uds=open" <<<"$out" && ! grep -qF -- "--host-uds=open" "$acme_djson"; then
  ok "add-org-runner.sh --dry-run previews adding --host-uds=open without modifying daemon.json"
else
  bad "add-org-runner.sh --dry-run daemon.json upgrade failed (code=$code)" "$out"
fi
out="$(bash "$ADD_SCRIPT" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 0 ] && grep -qF '"--host-uds=open"' "$acme_djson"; then
  djson_before="$(cat "$acme_djson")"
  out2="$(bash "$ADD_SCRIPT" --org acme-org 2>&1)"; code2=$?
  if [ "$code2" -eq 0 ] && [ "$(cat "$acme_djson")" = "$djson_before" ] && grep -qF "already configured" <<<"$out2"; then
    ok "add-org-runner.sh upgrades MO-10d daemon.json with --host-uds=open idempotently"
  else
    bad "add-org-runner.sh daemon.json re-run not idempotent (code=$code2)" "$out2"
  fi
else
  bad "add-org-runner.sh failed to add --host-uds=open (code=$code)" "$out"
fi

# preflight.sh --org with SDK_AGENT_ENABLED=true: passes with valid private UDS relay config, fails closed on gaps
SDK_IMG="ghcr.io/example-org/aidevteam-runner@sha256:$(printf 'c%.0s' {1..64})"
seed_sdk_org_ok() {
  reset_state; seed_org acme-org 1
  local uid
  uid="$(id -u aidevrunner-acme-org)"
  cat > "$USER_HOME_BASE/aidevrunner-acme-org/.config/docker/daemon.json" <<'EOF'
{
  "runtimes": {
    "runsc": {
      "path": "/usr/bin/runsc",
      "runtimeArgs": [
        "--ignore-cgroups",
        "--host-uds=open"
      ]
    }
  }
}
EOF
  cat >> "$RUNNER_ETC/orgs/acme-org.env" <<EOF
SDK_AGENT_ENABLED=true
SDK_AGENT_IMAGE=$SDK_IMG
SDK_AGENT_NETWORK=none
SDK_AGENT_RELAY_SOCKET_DIR=/run/user/${uid}/sdk-relay
SDK_AGENT_RELAY_PORT=18080
EOF
}

seed_sdk_org_ok
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 0 ] \
  && grep -qF "PASS  sdk_agent uses --network none" <<<"$out" \
  && grep -qF "PASS  rootless daemon.json configures runsc with minimal --host-uds=open" <<<"$out" \
  && grep -qF "sdk_agent=true" <<<"$out"; then
  ok "preflight --org passes when SDK_AGENT_ENABLED=true with --network none, UDS relay dir, and --host-uds=open"
else
  bad "preflight --org with valid SDK_AGENT_ENABLED=true failed (code=$code)" "$out"
fi

# Mutation/negative: SDK_AGENT_NETWORK=sdk_agent_egress (allows shared org allowlist) -> FAIL
seed_sdk_org_ok
sed -i 's/^SDK_AGENT_NETWORK=.*/SDK_AGENT_NETWORK=sdk_agent_egress/' "$RUNNER_ETC/orgs/acme-org.env"
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "allows shared org egress allowlist under rootless Docker" <<<"$out"; then
  ok "preflight --org FAILS when SDK_AGENT_ENABLED=true uses non-none network (shared org allowlist risk)"
else
  bad "preflight --org must fail when SDK_AGENT_NETWORK != none (code=$code)" "$out"
fi

# Negative: missing SDK_AGENT_RELAY_SOCKET_DIR -> FAIL
seed_sdk_org_ok
sed -i 's/^SDK_AGENT_RELAY_SOCKET_DIR=.*/SDK_AGENT_RELAY_SOCKET_DIR=/' "$RUNNER_ETC/orgs/acme-org.env"
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "FAIL  SDK_AGENT_RELAY_SOCKET_DIR is missing" <<<"$out"; then
  ok "preflight --org FAILS when SDK_AGENT_RELAY_SOCKET_DIR is missing"
else
  bad "preflight --org must fail when SDK_AGENT_RELAY_SOCKET_DIR missing (code=$code)" "$out"
fi

# Negative: daemon.json missing --host-uds=open (or using --host-uds=all) -> FAIL
seed_sdk_org_ok
sed -i '/"--host-uds=open"/d' "$USER_HOME_BASE/aidevrunner-acme-org/.config/docker/daemon.json"
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "must configure --host-uds=open" <<<"$out"; then
  ok "preflight --org FAILS when daemon.json lacks --host-uds=open"
else
  bad "preflight --org must fail without --host-uds=open (code=$code)" "$out"
fi

seed_sdk_org_ok
sed -i 's/--host-uds=open/--host-uds=all/' "$USER_HOME_BASE/aidevrunner-acme-org/.config/docker/daemon.json"
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "must configure --host-uds=open" <<<"$out"; then
  ok "preflight --org FAILS when daemon.json widens --host-uds=open to all"
else
  bad "preflight --org must fail on --host-uds=all (code=$code)" "$out"
fi

# Cross-org: two orgs sharing SDK_AGENT_RELAY_SOCKET_DIR -> FAIL
seed_sdk_org_ok
seed_org beta-org 1
acme_uid="$(id -u aidevrunner-acme-org)"
printf 'SDK_AGENT_RELAY_SOCKET_DIR=/run/user/%s/sdk-relay\n' "$acme_uid" >> "$RUNNER_ETC/orgs/beta-org.env"
out="$(bash "$PREFLIGHT" --control-center-url "$URL" --org acme-org 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "share or overlap SDK_AGENT_RELAY_SOCKET_DIR" <<<"$out"; then
  ok "preflight --org FAILS when two orgs share SDK_AGENT_RELAY_SOCKET_DIR"
else
  bad "preflight --org must catch shared SDK_AGENT_RELAY_SOCKET_DIR (code=$code)" "$out"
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