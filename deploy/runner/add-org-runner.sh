#!/usr/bin/env bash
# add-org-runner.sh — run BY A HUMAN OPERATOR, as root, on the runner VPS (MO-10 / MO-10b / MO-10d).
# Provisions or disables a per-org remote worker systemd instance (aidevteam-remote-worker@<org_slug>)
# with a dedicated per-org Linux user and an isolated per-org rootless Docker daemon (no `docker` group).
#
# What it does (add mode, default):
#   1. Validates --org <slug>, --label, --concurrency (1|2), and total VPS concurrency against --global-cap (default 3).
#   2. Derives a safe <=32-char per-org Linux user/group (aidevrunner-<slug> or adr-<prefix>-<hash6>), creates
#      the system user/group with a home directory (`--create-home --shell /usr/sbin/nologin`) if missing,
#      and removes the user from the `docker` group if present.
#   3. Allocates non-overlapping /etc/subuid and /etc/subgid ranges (>= 65536 IDs, idempotent), enables
#      systemd lingering (`loginctl enable-linger`), installs rootless Docker via `dockerd-rootless-setuptool.sh`,
#      and configures gVisor (`runsc` with `--ignore-cgroups`) in the user's `~/.config/docker/daemon.json`.
#   4. Creates /srv/aidevteam-runner/orgs/<slug>/{repos,worktrees} (0750, owner <user>:<group>), installs the
#      template unit aidevteam-remote-worker@.service, writes per-org slice resource limits drop-in
#      /etc/systemd/system/user-<uid>.slice.d/50-aidevteam-limits.conf (MemoryHigh, MemoryMax, MemorySwapMax=0,
#      CPUQuota, TasksMax), and writes /etc/systemd/system/aidevteam-remote-worker@<slug>.service.d/user.conf
#      with User=<user>, Group=<group>, DOCKER_HOST=unix:///run/user/<uid>/docker.sock,
#      BindPaths/ReadWritePaths=/run/user/<uid>, After=/Requires=user@<uid>.service, and worker limits.
#   5. Writes /etc/aidevteam-runner/orgs/<slug>.env (0640, root:<group>) from remote-worker.env.example ONLY if
#      missing (never overwrites an existing env file, never reads or prints any token content). If an existing
#      env/token file is present, normalizes ownership/mode (env 0640 root:<group>, token 0400 <user>:<group>).
#   6. Prints next steps: create an org runner credential via Control Center admin CLI, write the token (0400),
#      update host-egress allowlist (including ghcr.io/CDN for rootless image pulls), run preflight.sh --org <slug>,
#      then `systemctl enable --now aidevteam-remote-worker@<slug>`.
#
# What it does (--remove):
#   Runs `systemctl disable --now aidevteam-remote-worker@<slug>` and prints credential revocation instructions.
#   It NEVER deletes org repos, worktrees, env files, or token files.
#
# Usage:
#   add-org-runner.sh --org <slug> [--label <label>] [--concurrency 1|2] [--global-cap 3]
#                     [--org-memory-max 4G] [--org-memory-high 3G] [--org-cpu-quota 200%] [--org-tasks-max 1024]
#                     [--worker-memory-max 1G] [--worker-memory-high 768M] [--worker-cpu-quota 100%] [--worker-tasks-max 256]
#                     [--vps-memory-budget 12G] [--dry-run]
#   add-org-runner.sh --remove --org <slug> [--dry-run]
#
# Env (defaults in brackets; tests override them):
#   RUNNER_DATA [/srv/aidevteam-runner]  RUNNER_ETC [/etc/aidevteam-runner]
#   SYSTEMD_DIR [/etc/systemd/system]    RUNNER_USER [aidevrunner]
#   SUBUID_FILE [/etc/subuid]            SUBGID_FILE [/etc/subgid]
#   USER_HOME_BASE [/home]               SUBID_RANGE_START [200000]
#   SUBID_COUNT [65536]                  ROOTLESS_SETUPTOOL [dockerd-rootless-setuptool.sh]
#   RUNSC_PATH [resolved from PATH]
#   ORG_MEMORY_MAX [4G]                  ORG_MEMORY_HIGH [75% of ORG_MEMORY_MAX]
#   ORG_CPU_QUOTA [200%]                 ORG_TASKS_MAX [1024]
#   WORKER_MEMORY_MAX [1G]               WORKER_MEMORY_HIGH [75% of WORKER_MEMORY_MAX]
#   WORKER_CPU_QUOTA [100%]              WORKER_TASKS_MAX [256]
#   VPS_MEMORY_BUDGET [12G]

set -euo pipefail

usage() { sed -n '2,42p' "$0" | sed 's/^# \{0,1\}//'; }
die_arg() { echo "ERROR: $1" >&2; exit 2; }
die_err() { echo "ERROR: $1" >&2; exit 1; }

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
RUNNER_DATA="${RUNNER_DATA:-/srv/aidevteam-runner}"
RUNNER_ETC="${RUNNER_ETC:-/etc/aidevteam-runner}"
SYSTEMD_DIR="${SYSTEMD_DIR:-/etc/systemd/system}"
RUNNER_USER="${RUNNER_USER:-aidevrunner}"
SUBUID_FILE="${SUBUID_FILE:-/etc/subuid}"
SUBGID_FILE="${SUBGID_FILE:-/etc/subgid}"
USER_HOME_BASE="${USER_HOME_BASE:-/home}"
SUBID_RANGE_START="${SUBID_RANGE_START:-200000}"
SUBID_COUNT="${SUBID_COUNT:-65536}"
ROOTLESS_SETUPTOOL="${ROOTLESS_SETUPTOOL:-dockerd-rootless-setuptool.sh}"
RUNSC_PATH="${RUNSC_PATH:-}"
TEMPLATE_UNIT="aidevteam-remote-worker@.service"
ORG_USER_LIB="$SCRIPT_DIR/org-user-lib.sh"

ORG_MEMORY_MAX="${ORG_MEMORY_MAX:-4G}"
ORG_MEMORY_HIGH="${ORG_MEMORY_HIGH:-}"
ORG_CPU_QUOTA="${ORG_CPU_QUOTA:-200%}"
ORG_TASKS_MAX="${ORG_TASKS_MAX:-1024}"
WORKER_MEMORY_MAX="${WORKER_MEMORY_MAX:-1G}"
WORKER_MEMORY_HIGH="${WORKER_MEMORY_HIGH:-}"
WORKER_CPU_QUOTA="${WORKER_CPU_QUOTA:-100%}"
WORKER_TASKS_MAX="${WORKER_TASKS_MAX:-256}"
VPS_MEMORY_BUDGET="${VPS_MEMORY_BUDGET:-12G}"

[ -f "$ORG_USER_LIB" ] || die_err "missing $(basename "$ORG_USER_LIB") next to this script"
# shellcheck source=deploy/runner/org-user-lib.sh
source "$ORG_USER_LIB"

ORG=""
LABEL=""
CONCURRENCY="1"
GLOBAL_CAP="3"
REMOVE=false
DRY_RUN=false
LABEL_SET=false
CONCURRENCY_SET=false
LIMITS_SET=false

while [ $# -gt 0 ]; do
  case "$1" in
    --org) [ $# -ge 2 ] || die_arg "--org needs a value"; ORG="$2"; shift 2 ;;
    --label) [ $# -ge 2 ] || die_arg "--label needs a value"; LABEL="$2"; LABEL_SET=true; shift 2 ;;
    --concurrency) [ $# -ge 2 ] || die_arg "--concurrency needs a value"; CONCURRENCY="$2"; CONCURRENCY_SET=true; shift 2 ;;
    --global-cap) [ $# -ge 2 ] || die_arg "--global-cap needs a value"; GLOBAL_CAP="$2"; shift 2 ;;
    --org-memory-max) [ $# -ge 2 ] || die_arg "--org-memory-max needs a value"; ORG_MEMORY_MAX="$2"; LIMITS_SET=true; shift 2 ;;
    --org-memory-high) [ $# -ge 2 ] || die_arg "--org-memory-high needs a value"; ORG_MEMORY_HIGH="$2"; LIMITS_SET=true; shift 2 ;;
    --org-cpu-quota) [ $# -ge 2 ] || die_arg "--org-cpu-quota needs a value"; ORG_CPU_QUOTA="$2"; LIMITS_SET=true; shift 2 ;;
    --org-tasks-max) [ $# -ge 2 ] || die_arg "--org-tasks-max needs a value"; ORG_TASKS_MAX="$2"; LIMITS_SET=true; shift 2 ;;
    --worker-memory-max) [ $# -ge 2 ] || die_arg "--worker-memory-max needs a value"; WORKER_MEMORY_MAX="$2"; LIMITS_SET=true; shift 2 ;;
    --worker-memory-high) [ $# -ge 2 ] || die_arg "--worker-memory-high needs a value"; WORKER_MEMORY_HIGH="$2"; LIMITS_SET=true; shift 2 ;;
    --worker-cpu-quota) [ $# -ge 2 ] || die_arg "--worker-cpu-quota needs a value"; WORKER_CPU_QUOTA="$2"; LIMITS_SET=true; shift 2 ;;
    --worker-tasks-max) [ $# -ge 2 ] || die_arg "--worker-tasks-max needs a value"; WORKER_TASKS_MAX="$2"; LIMITS_SET=true; shift 2 ;;
    --vps-memory-budget) [ $# -ge 2 ] || die_arg "--vps-memory-budget needs a value"; VPS_MEMORY_BUDGET="$2"; LIMITS_SET=true; shift 2 ;;
    --remove) REMOVE=true; shift ;;
    --dry-run) DRY_RUN=true; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die_arg "unknown argument: $1" ;;
  esac
done

# ---------- validation ----------
ORG_RE='^[a-z0-9][a-z0-9-]{1,62}$'
LABEL_RE='^[A-Za-z0-9._:-]{1,100}$'

[ -n "$ORG" ] || die_arg "--org is required"
if ! [[ "$ORG" =~ $ORG_RE ]]; then
  die_arg "--org must match ^[a-z0-9][a-z0-9-]{1,62}$ (2-63 chars, lowercase letters, digits, '-')"
fi

for var in RUNNER_DATA RUNNER_ETC SYSTEMD_DIR SUBUID_FILE SUBGID_FILE USER_HOME_BASE; do
  val="${!var}"
  if ! [[ "$val" =~ ^/[A-Za-z0-9._/-]+$ ]] || [[ "$val" == *..* ]]; then
    die_arg "$var must be a safe absolute path"
  fi
done
if ! [[ "$RUNNER_USER" =~ ^[a-z_][a-z0-9_-]{0,31}$ ]]; then
  die_arg "RUNNER_USER is not a valid user name"
fi
if ! [[ "$SUBID_RANGE_START" =~ ^[1-9][0-9]*$ ]]; then
  die_arg "SUBID_RANGE_START must be a positive integer"
fi
if ! [[ "$SUBID_COUNT" =~ ^[1-9][0-9]*$ ]] || [ "$SUBID_COUNT" -lt 65536 ]; then
  die_arg "SUBID_COUNT must be an integer >= 65536"
fi

if ! [[ "$GLOBAL_CAP" =~ ^[1-9][0-9]*$ ]]; then
  die_arg "--global-cap must be a positive integer"
fi

run() {
  if $DRY_RUN; then
    printf 'DRY-RUN:'; printf ' %q' "$@"; printf '\n'
  else
    "$@"
  fi
}

ORG_USER="$(org_linux_user "$ORG")" || die_err "failed to derive Linux user for org '$ORG'"
ORG_GROUP="$ORG_USER"

SERVICE_INSTANCE="aidevteam-remote-worker@${ORG}"
DROPIN_DIR="$SYSTEMD_DIR/${SERVICE_INSTANCE}.service.d"
DROPIN_FILE="$DROPIN_DIR/user.conf"
ORG_DATA_DIR="$RUNNER_DATA/orgs/$ORG"
ORG_REPOS_DIR="$ORG_DATA_DIR/repos"
ORG_WORKTREES_DIR="$ORG_DATA_DIR/worktrees"
ORG_ENV="$RUNNER_ETC/orgs/$ORG.env"
ORG_TOKEN_PATH="$RUNNER_ETC/orgs/$ORG.token"

if $REMOVE; then
  if $LABEL_SET || $CONCURRENCY_SET || $LIMITS_SET; then
    die_arg "--label, --concurrency, and resource limit flags cannot be used with --remove"
  fi
  if ! $DRY_RUN; then
    [ "$(id -u)" -eq 0 ] || die_arg "run as root"
    command -v systemctl >/dev/null 2>&1 || die_err "required command not found: systemctl"
  fi

  run systemctl disable --now "$SERVICE_INSTANCE" || true

  cat <<EOF
Disabled/stopped ${SERVICE_INSTANCE} (data, env, and token files were NOT deleted).
Next steps for the operator:
  1. List credentials for this org on Control Center:
       node packages/db/dist/admin-cli.js runner credential list ${ORG}
  2. Revoke the credential immediately:
       node packages/db/dist/admin-cli.js runner credential revoke <credential_id> <github_user_id>
  3. Kept untouched (remove manually only after backup/offboarding):
       ${ORG_DATA_DIR}
       ${ORG_ENV}
       ${ORG_TOKEN_PATH}
EOF
  exit 0
fi

# ---------- add mode validation ----------
if [ -z "$LABEL" ]; then
  LABEL="runner-$ORG"
fi
if ! [[ "$LABEL" =~ $LABEL_RE ]]; then
  die_arg "--label must match ^[A-Za-z0-9._:-]{1,100}$"
fi
if ! [[ "$CONCURRENCY" =~ ^[12]$ ]]; then
  die_arg "--concurrency must be 1 or 2"
fi

for f in "$SCRIPT_DIR/$TEMPLATE_UNIT" "$SCRIPT_DIR/remote-worker.env.example"; do
  [ -f "$f" ] || die_err "missing $(basename "$f") next to this script"
done

# Read only WORKER_CONCURRENCY from an env file (default 1 when omitted, matching RemoteWorkerEnvSchema).
read_env_concurrency() {
  local file="$1"
  local raw
  raw="$(grep -E '^WORKER_CONCURRENCY=' "$file" 2>/dev/null | tail -n 1 | cut -d= -f2- | tr -d '[:space:]"'"'" || true)"
  if [ -z "$raw" ]; then
    echo "1"
    return 0
  fi
  if ! [[ "$raw" =~ ^[1-9][0-9]*$ ]]; then
    return 1
  fi
  echo "$raw"
}

legacy_concurrency=0
if [ -L "$RUNNER_ETC/remote-worker.env" ]; then
  die_err "$RUNNER_ETC/remote-worker.env must not be a symlink"
elif [ -f "$RUNNER_ETC/remote-worker.env" ]; then
  legacy_concurrency="$(read_env_concurrency "$RUNNER_ETC/remote-worker.env")" \
    || die_err "invalid WORKER_CONCURRENCY in $RUNNER_ETC/remote-worker.env"
fi

existing_orgs_concurrency=0
self_exists=false
if [ -L "$ORG_ENV" ]; then
  die_err "$ORG_ENV must not be a symlink"
fi
if [ -d "$RUNNER_ETC/orgs" ]; then
  shopt -s nullglob
  for env_path in "$RUNNER_ETC/orgs/"*.env; do
    [ -L "$env_path" ] && die_err "org env file must not be a symlink: $env_path"
    [ -f "$env_path" ] || continue
    c="$(read_env_concurrency "$env_path")" || die_err "invalid WORKER_CONCURRENCY in $env_path"
    existing_orgs_concurrency=$((existing_orgs_concurrency + c))
    if [ "$env_path" = "$ORG_ENV" ]; then
      self_exists=true
    fi
  done
  shopt -u nullglob
fi

if $self_exists; then
  projected_concurrency=$((legacy_concurrency + existing_orgs_concurrency))
else
  projected_concurrency=$((legacy_concurrency + existing_orgs_concurrency + CONCURRENCY))
fi

if [ "$projected_concurrency" -gt "$GLOBAL_CAP" ]; then
  die_err "total VPS concurrency ($projected_concurrency) exceeds global cap ($GLOBAL_CAP) [legacy=$legacy_concurrency, existing_orgs=$existing_orgs_concurrency, requested=$CONCURRENCY]"
fi

# ---------- systemd resource limits validation & VPS memory budget check (MO-10e) ----------
parse_memory_bytes() {
  local raw="$1"
  if ! [[ "$raw" =~ ^([1-9][0-9]*)([KMGT]?)$ ]]; then
    return 1
  fi
  local num="${BASH_REMATCH[1]}"
  local unit="${BASH_REMATCH[2]}"
  local mult=1
  case "$unit" in
    "") mult=1 ;;
    K)  mult=1024 ;;
    M)  mult=$((1024 * 1024)) ;;
    G)  mult=$((1024 * 1024 * 1024)) ;;
    T)  mult=$((1024 * 1024 * 1024 * 1024)) ;;
  esac
  local max_num=$((9223372036854775807 / mult))
  if [ "${#num}" -gt 15 ] || [ "$num" -gt "$max_num" ]; then
    return 1
  fi
  echo $((num * mult))
}

default_memory_high() {
  local max_bytes="$1"
  local high_bytes=$(( (max_bytes * 3) / 4 ))
  [ "$high_bytes" -ge 1 ] || high_bytes=1
  local g=$((1024 * 1024 * 1024))
  local m=$((1024 * 1024))
  local k=1024
  if [ "$high_bytes" -ge "$g" ] && [ $((high_bytes % g)) -eq 0 ]; then
    echo "$((high_bytes / g))G"
  elif [ "$high_bytes" -ge "$m" ] && [ $((high_bytes % m)) -eq 0 ]; then
    echo "$((high_bytes / m))M"
  elif [ "$high_bytes" -ge "$k" ] && [ $((high_bytes % k)) -eq 0 ]; then
    echo "$((high_bytes / k))K"
  else
    echo "$high_bytes"
  fi
}

org_mem_max_bytes="$(parse_memory_bytes "$ORG_MEMORY_MAX")" \
  || die_arg "ORG_MEMORY_MAX must be a positive systemd memory size (e.g. 4G, 512M, or bytes; got '$ORG_MEMORY_MAX')"
if [ -z "$ORG_MEMORY_HIGH" ]; then
  ORG_MEMORY_HIGH="$(default_memory_high "$org_mem_max_bytes")"
fi
org_mem_high_bytes="$(parse_memory_bytes "$ORG_MEMORY_HIGH")" \
  || die_arg "ORG_MEMORY_HIGH must be a positive systemd memory size (e.g. 3G, 384M, or bytes; got '$ORG_MEMORY_HIGH')"
if [ "$org_mem_high_bytes" -gt "$org_mem_max_bytes" ]; then
  die_arg "ORG_MEMORY_HIGH ($ORG_MEMORY_HIGH) must be <= ORG_MEMORY_MAX ($ORG_MEMORY_MAX)"
fi
if ! [[ "$ORG_CPU_QUOTA" =~ ^[1-9][0-9]*%$ ]]; then
  die_arg "ORG_CPU_QUOTA must be a positive percentage like 200% (got '$ORG_CPU_QUOTA')"
fi
if ! [[ "$ORG_TASKS_MAX" =~ ^[1-9][0-9]*$ ]]; then
  die_arg "ORG_TASKS_MAX must be a positive integer (got '$ORG_TASKS_MAX')"
fi

worker_mem_max_bytes="$(parse_memory_bytes "$WORKER_MEMORY_MAX")" \
  || die_arg "WORKER_MEMORY_MAX must be a positive systemd memory size (e.g. 1G, 512M, or bytes; got '$WORKER_MEMORY_MAX')"
if [ -z "$WORKER_MEMORY_HIGH" ]; then
  WORKER_MEMORY_HIGH="$(default_memory_high "$worker_mem_max_bytes")"
fi
worker_mem_high_bytes="$(parse_memory_bytes "$WORKER_MEMORY_HIGH")" \
  || die_arg "WORKER_MEMORY_HIGH must be a positive systemd memory size (e.g. 768M, 384M, or bytes; got '$WORKER_MEMORY_HIGH')"
if [ "$worker_mem_high_bytes" -gt "$worker_mem_max_bytes" ]; then
  die_arg "WORKER_MEMORY_HIGH ($WORKER_MEMORY_HIGH) must be <= WORKER_MEMORY_MAX ($WORKER_MEMORY_MAX)"
fi
if ! [[ "$WORKER_CPU_QUOTA" =~ ^[1-9][0-9]*%$ ]]; then
  die_arg "WORKER_CPU_QUOTA must be a positive percentage like 100% (got '$WORKER_CPU_QUOTA')"
fi
if ! [[ "$WORKER_TASKS_MAX" =~ ^[1-9][0-9]*$ ]]; then
  die_arg "WORKER_TASKS_MAX must be a positive integer (got '$WORKER_TASKS_MAX')"
fi

vps_mem_budget_bytes="$(parse_memory_bytes "$VPS_MEMORY_BUDGET")" \
  || die_arg "VPS_MEMORY_BUDGET must be a positive systemd memory size (e.g. 12G, 8192M, or bytes; got '$VPS_MEMORY_BUDGET')"

existing_self_uid=""
if id -u "$ORG_USER" >/dev/null 2>&1; then
  existing_self_uid="$(id -u "$ORG_USER" 2>/dev/null || true)"
fi

existing_orgs_mem_bytes=0
shopt -s nullglob
for slice_conf in "$SYSTEMD_DIR"/user-*.slice.d/50-aidevteam-limits.conf; do
  [ -L "$slice_conf" ] && die_err "slice drop-in must not be a symlink: $slice_conf"
  [ -f "$slice_conf" ] || continue
  if [ -n "$existing_self_uid" ] && [ "$slice_conf" = "$SYSTEMD_DIR/user-${existing_self_uid}.slice.d/50-aidevteam-limits.conf" ]; then
    continue
  fi
  raw_mem="$(grep -E '^[[:space:]]*MemoryMax=' "$slice_conf" 2>/dev/null | tail -n 1 | cut -d= -f2- | tr -d '[:space:]' || true)"
  [ -n "$raw_mem" ] || die_err "missing MemoryMax in existing slice drop-in: $slice_conf"
  mem_b="$(parse_memory_bytes "$raw_mem")" || die_err "invalid MemoryMax '$raw_mem' in $slice_conf"
  existing_orgs_mem_bytes=$((existing_orgs_mem_bytes + mem_b))
done
shopt -u nullglob

projected_mem_bytes=$((existing_orgs_mem_bytes + org_mem_max_bytes))
if [ "$projected_mem_bytes" -gt "$vps_mem_budget_bytes" ]; then
  die_err "total org MemoryMax (${projected_mem_bytes}B = existing ${existing_orgs_mem_bytes}B + requested ${ORG_MEMORY_MAX}/${org_mem_max_bytes}B) exceeds VPS memory budget (${VPS_MEMORY_BUDGET}/${vps_mem_budget_bytes}B)"
fi

if ! $DRY_RUN; then
  [ "$(id -u)" -eq 0 ] || die_arg "run as root"
  for cmd in systemctl install id useradd usermod gpasswd loginctl runuser getent chmod chown awk sort newuidmap newgidmap "$ROOTLESS_SETUPTOOL"; do
    command -v "$cmd" >/dev/null 2>&1 || die_err "required command not found: $cmd"
  done
  if [ -z "$RUNSC_PATH" ]; then
    RUNSC_PATH="$(command -v runsc 2>/dev/null || true)"
  fi
  if [ -z "$RUNSC_PATH" ] || [ ! -x "$RUNSC_PATH" ]; then
    die_err "runsc binary not found (install gVisor per RUNNER_ISOLATION.md step 1 or set RUNSC_PATH)"
  fi
else
  if [ -z "$RUNSC_PATH" ]; then
    RUNSC_PATH="$(command -v runsc 2>/dev/null || echo "/usr/bin/runsc")"
  fi
fi
if [[ "$RUNSC_PATH" == *\"* ]] || [[ "$RUNSC_PATH" == *\\* ]] || [[ "$RUNSC_PATH" != /* ]] || [[ "$RUNSC_PATH" == *..* ]]; then
  die_arg "RUNSC_PATH must be a safe absolute path without quotes or backslashes"
fi

# ---------- per-org Linux user/group, home, docker group removal, subuid/subgid, rootless daemon ----------
if $DRY_RUN || ! id -u "$ORG_USER" >/dev/null 2>&1; then
  if ! $DRY_RUN && command -v getent >/dev/null 2>&1 && getent group "$ORG_GROUP" >/dev/null 2>&1; then
    run useradd --system --create-home --home-dir "$USER_HOME_BASE/$ORG_USER" --shell /usr/sbin/nologin -g "$ORG_GROUP" "$ORG_USER"
  else
    run useradd --system --create-home --home-dir "$USER_HOME_BASE/$ORG_USER" --shell /usr/sbin/nologin "$ORG_USER"
  fi
fi

ORG_HOME=""
if id -u "$ORG_USER" >/dev/null 2>&1; then
  ORG_HOME="$(getent passwd "$ORG_USER" 2>/dev/null | cut -d: -f6 || true)"
fi
if [ -z "$ORG_HOME" ] || [ "$ORG_HOME" = "/nonexistent" ] || [ "$ORG_HOME" = "/" ]; then
  ORG_HOME="$USER_HOME_BASE/$ORG_USER"
  if id -u "$ORG_USER" >/dev/null 2>&1; then
    run usermod -d "$ORG_HOME" "$ORG_USER"
  fi
fi
if ! [[ "$ORG_HOME" =~ ^/[A-Za-z0-9._/-]+$ ]] || [[ "$ORG_HOME" == *..* ]] || [ "$ORG_HOME" = "/" ]; then
  die_err "unsafe home directory for $ORG_USER: $ORG_HOME"
fi
run install -d -m 0700 -o "$ORG_USER" -g "$ORG_GROUP" "$ORG_HOME"

# Remove per-org user from the root-equivalent 'docker' group if present (MO-10d).
in_docker_group=false
if id -u "$ORG_USER" >/dev/null 2>&1; then
  for g in $(id -nG "$ORG_USER" 2>/dev/null || true); do
    if [ "$g" = "docker" ]; then
      in_docker_group=true
      break
    fi
  done
fi
if $in_docker_group; then
  run gpasswd -d "$ORG_USER" docker
elif $DRY_RUN; then
  echo "DRY-RUN: remove $ORG_USER from 'docker' group if member (gpasswd -d $ORG_USER docker)"
fi

# Non-overlapping /etc/subuid and /etc/subgid allocation (idempotent, >= 65536 IDs per org).
[ -L "$SUBUID_FILE" ] && die_err "$SUBUID_FILE must not be a symlink"
[ -L "$SUBGID_FILE" ] && die_err "$SUBGID_FILE must not be a symlink"

validate_subid_entry_for_user() {
  local file="$1" target_user="$2"
  [ -f "$file" ] || return 1
  awk -F: -v u="$target_user" '
    /^[[:space:]]*(#|$)/ { next }
    {
      if (NF != 3 || $2 !~ /^[0-9]+$/ || $3 !~ /^[1-9][0-9]*$/) {
        exit 3
      }
      s = $2 + 0; c = $3 + 0; e = s + c - 1
      if ($1 == u) {
        if (found) exit 4
        found = 1; us = s; uc = c; ue = e
      } else {
        os[++n] = s; oe[n] = e
      }
    }
    END {
      if (!found) exit 1
      if (uc < 65536) exit 5
      for (i = 1; i <= n; i++) {
        if (us <= oe[i] && os[i] <= ue) exit 6
      }
      printf "%s:%s\n", us, uc
      exit 0
    }
  ' "$file"
}

find_free_subid_start() {
  local min_start="$1" need="$2" f1="$3" f2="$4"
  {
    [ -f "$f1" ] && cat "$f1"
    [ -f "$f2" ] && cat "$f2"
  } | awk -F: '
    /^[[:space:]]*(#|$)/ { next }
    {
      if (NF != 3 || $2 !~ /^[0-9]+$/ || $3 !~ /^[1-9][0-9]*$/) exit 3
      printf "%s %s\n", $2, ($2 + $3 - 1)
    }
  ' | sort -n -k1,1 -k2,2 | awk -v cand="$min_start" -v need="$need" '
    {
      s = $1 + 0; e = $2 + 0
      if (cand + need - 1 < s) {
        print cand
        done = 1
        exit 0
      }
      if (cand <= e) cand = e + 1
    }
    END {
      if (!done) {
        if (cand + need - 1 > 4294967294) exit 7
        print cand
      }
    }
  '
}

range_is_free_in_file() {
  local file="$1" r_start="$2" r_count="$3"
  [ -f "$file" ] || return 0
  awk -F: -v us="$r_start" -v ue="$((r_start + r_count - 1))" '
    /^[[:space:]]*(#|$)/ { next }
    {
      if (NF != 3 || $2 !~ /^[0-9]+$/ || $3 !~ /^[1-9][0-9]*$/) exit 3
      s = $2 + 0; e = s + $3 - 1
      if (us <= e && s <= ue) exit 1
    }
  ' "$file"
}

append_subid_line() {
  local file="$1" user="$2" start="$3" count="$4"
  if $DRY_RUN; then
    echo "DRY-RUN: append '${user}:${start}:${count}' to ${file}"
    return 0
  fi
  local tmp_sub
  tmp_sub="$(mktemp "${TMPDIR:-/tmp}/org-subid.XXXXXX")"
  if [ -f "$file" ]; then
    cat "$file" > "$tmp_sub"
  fi
  printf '%s:%s:%s\n' "$user" "$start" "$count" >> "$tmp_sub"
  install -m 0644 -o root -g root "$tmp_sub" "$file"
  rm -f "$tmp_sub"
}

uid_existing=""
gid_existing=""
uid_rc=0; gid_rc=0
if [ -f "$SUBUID_FILE" ]; then
  uid_existing="$(validate_subid_entry_for_user "$SUBUID_FILE" "$ORG_USER")" || uid_rc=$?
  case "$uid_rc" in
    0|1) ;;
    3) die_err "malformed line in $SUBUID_FILE" ;;
    4) die_err "duplicate $ORG_USER entries in $SUBUID_FILE" ;;
    5) die_err "$ORG_USER subuid count in $SUBUID_FILE is < 65536" ;;
    6) die_err "$ORG_USER subuid range in $SUBUID_FILE overlaps another entry" ;;
    *) die_err "failed to validate $SUBUID_FILE (code=$uid_rc)" ;;
  esac
fi
if [ -f "$SUBGID_FILE" ]; then
  gid_existing="$(validate_subid_entry_for_user "$SUBGID_FILE" "$ORG_USER")" || gid_rc=$?
  case "$gid_rc" in
    0|1) ;;
    3) die_err "malformed line in $SUBGID_FILE" ;;
    4) die_err "duplicate $ORG_USER entries in $SUBGID_FILE" ;;
    5) die_err "$ORG_USER subgid count in $SUBGID_FILE is < 65536" ;;
    6) die_err "$ORG_USER subgid range in $SUBGID_FILE overlaps another entry" ;;
    *) die_err "failed to validate $SUBGID_FILE (code=$gid_rc)" ;;
  esac
fi

if [ -n "$uid_existing" ] && [ -n "$gid_existing" ]; then
  ORG_SUBUID_START="${uid_existing%%:*}"
elif [ -n "$uid_existing" ]; then
  u_s="${uid_existing%%:*}"; u_c="${uid_existing##*:}"
  ORG_SUBUID_START="$u_s"
  if range_is_free_in_file "$SUBGID_FILE" "$u_s" "$u_c"; then
    append_subid_line "$SUBGID_FILE" "$ORG_USER" "$u_s" "$u_c"
  else
    alloc_start="$(find_free_subid_start "$SUBID_RANGE_START" "$SUBID_COUNT" "$SUBUID_FILE" "$SUBGID_FILE")" \
      || die_err "failed to find free subgid range"
    append_subid_line "$SUBGID_FILE" "$ORG_USER" "$alloc_start" "$SUBID_COUNT"
  fi
elif [ -n "$gid_existing" ]; then
  g_s="${gid_existing%%:*}"; g_c="${gid_existing##*:}"
  if range_is_free_in_file "$SUBUID_FILE" "$g_s" "$g_c"; then
    ORG_SUBUID_START="$g_s"
    append_subid_line "$SUBUID_FILE" "$ORG_USER" "$g_s" "$g_c"
  else
    alloc_start="$(find_free_subid_start "$SUBID_RANGE_START" "$SUBID_COUNT" "$SUBUID_FILE" "$SUBGID_FILE")" \
      || die_err "failed to find free subuid range"
    ORG_SUBUID_START="$alloc_start"
    append_subid_line "$SUBUID_FILE" "$ORG_USER" "$alloc_start" "$SUBID_COUNT"
  fi
else
  alloc_start="$(find_free_subid_start "$SUBID_RANGE_START" "$SUBID_COUNT" "$SUBUID_FILE" "$SUBGID_FILE")" \
    || die_err "failed to find free subuid/subgid range"
  ORG_SUBUID_START="$alloc_start"
  append_subid_line "$SUBUID_FILE" "$ORG_USER" "$alloc_start" "$SUBID_COUNT"
  append_subid_line "$SUBGID_FILE" "$ORG_USER" "$alloc_start" "$SUBID_COUNT"
fi

if $DRY_RUN; then
  ORG_UID="$(id -u "$ORG_USER" 2>/dev/null || echo "<uid>")"
else
  ORG_UID="$(id -u "$ORG_USER")" || die_err "failed to resolve UID for $ORG_USER"
  [[ "$ORG_UID" =~ ^[0-9]+$ ]] || die_err "resolved UID for $ORG_USER is not numeric: $ORG_UID"
fi

# Write per-org slice resource limits drop-in BEFORE starting user@<uid>.service (MO-10e).
SLICE_DROPIN_DIR="$SYSTEMD_DIR/user-${ORG_UID}.slice.d"
SLICE_DROPIN_FILE="$SLICE_DROPIN_DIR/50-aidevteam-limits.conf"
[ -L "$SLICE_DROPIN_DIR" ] && die_err "$SLICE_DROPIN_DIR must not be a symlink"
[ -L "$SLICE_DROPIN_FILE" ] && die_err "$SLICE_DROPIN_FILE must not be a symlink"

render_slice_limits_conf() {
  cat <<SLICE_EOF
[Slice]
MemoryHigh=${ORG_MEMORY_HIGH}
MemoryMax=${ORG_MEMORY_MAX}
MemorySwapMax=0
CPUQuota=${ORG_CPU_QUOTA}
TasksMax=${ORG_TASKS_MAX}
SLICE_EOF
}

run install -d -m 0755 -o root -g root "$SYSTEMD_DIR" "$SLICE_DROPIN_DIR"
if $DRY_RUN; then
  echo "DRY-RUN: write $SLICE_DROPIN_FILE (mode 0644, owner root:root)"
  render_slice_limits_conf | sed 's/^/DRY-RUN:   /'
else
  tmp_slice="$(mktemp "${TMPDIR:-/tmp}/org-slice-limits.XXXXXX")"
  trap 'rm -f "$tmp_slice"' EXIT
  render_slice_limits_conf > "$tmp_slice"
  install -m 0644 -o root -g root "$tmp_slice" "$SLICE_DROPIN_FILE"
  rm -f "$tmp_slice"
  trap - EXIT
fi
run systemctl daemon-reload

# Enable linger and ensure user systemd manager is running for rootless Docker.
run loginctl enable-linger "$ORG_USER"
run systemctl start "user@${ORG_UID}.service"

# Install rootless Docker daemon via official setup tool (idempotent).
ROOTLESS_UNIT="$ORG_HOME/.config/systemd/user/docker.service"
if [ -f "$ROOTLESS_UNIT" ]; then
  echo "keep existing rootless Docker unit ($ROOTLESS_UNIT)"
else
  run runuser -u "$ORG_USER" -- env \
    "HOME=$ORG_HOME" \
    "XDG_RUNTIME_DIR=/run/user/$ORG_UID" \
    "DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$ORG_UID/bus" \
    "PATH=${PATH}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" \
    "$ROOTLESS_SETUPTOOL" install --force
fi

# Configure runsc runtime in the org user's rootless daemon.json (--ignore-cgroups for rootless, --host-uds=open for SDK-2d UDS relay).
ORG_DOCKER_CFG_DIR="$ORG_HOME/.config/docker"
ORG_DAEMON_JSON="$ORG_DOCKER_CFG_DIR/daemon.json"
[ -L "$ORG_DAEMON_JSON" ] && die_err "$ORG_DAEMON_JSON must not be a symlink"
run install -d -m 0700 -o "$ORG_USER" -g "$ORG_GROUP" "$ORG_HOME/.config" "$ORG_DOCKER_CFG_DIR"
if [ -f "$ORG_DAEMON_JSON" ]; then
  if ! grep -q '"runsc"' "$ORG_DAEMON_JSON"; then
    die_err "$ORG_DAEMON_JSON already exists without 'runsc'; configure runtimes.runsc manually before re-running"
  fi
  if grep -q '"--host-uds=open"' "$ORG_DAEMON_JSON"; then
    echo "keep existing $ORG_DAEMON_JSON (runsc and --host-uds=open already configured)"
  elif grep -q '"--host-uds=' "$ORG_DAEMON_JSON"; then
    die_err "$ORG_DAEMON_JSON already sets a non-open --host-uds flag; set --host-uds=open manually before re-running"
  elif grep -q '"--ignore-cgroups"' "$ORG_DAEMON_JSON"; then
    if $DRY_RUN; then
      echo "DRY-RUN: update $ORG_DAEMON_JSON to add --host-uds=open to runsc.runtimeArgs"
    else
      tmp_djson="$(mktemp "${TMPDIR:-/tmp}/org-daemon-json.XXXXXX")"
      trap 'rm -f "$tmp_djson"' EXIT
      awk '
        {
          if (!done && index($0, "\"--ignore-cgroups\"") > 0) {
            sub(/"--ignore-cgroups"[[:space:]]*,?[[:space:]]*$/, "\"--ignore-cgroups\",")
            print $0
            match($0, /^[[:space:]]*/)
            indent = substr($0, RSTART, RLENGTH)
            printf "%s\"--host-uds=open\"\n", indent
            done = 1
            next
          }
          print $0
        }
      ' "$ORG_DAEMON_JSON" > "$tmp_djson"
      install -m 0644 -o "$ORG_USER" -g "$ORG_GROUP" "$tmp_djson" "$ORG_DAEMON_JSON"
      rm -f "$tmp_djson"
      trap - EXIT
    fi
  else
    die_err "$ORG_DAEMON_JSON already exists without '--host-uds=open'; add \"--host-uds=open\" to runtimes.runsc.runtimeArgs manually"
  fi
elif $DRY_RUN; then
  echo "DRY-RUN: write $ORG_DAEMON_JSON (runtimes.runsc path=$RUNSC_PATH, runtimeArgs=[--ignore-cgroups, --host-uds=open])"
else
  tmp_djson="$(mktemp "${TMPDIR:-/tmp}/org-daemon-json.XXXXXX")"
  trap 'rm -f "$tmp_djson"' EXIT
  cat > "$tmp_djson" <<JSON_EOF
{
  "runtimes": {
    "runsc": {
      "path": "${RUNSC_PATH}",
      "runtimeArgs": [
        "--ignore-cgroups",
        "--host-uds=open"
      ]
    }
  }
}
JSON_EOF
  install -m 0644 -o "$ORG_USER" -g "$ORG_GROUP" "$tmp_djson" "$ORG_DAEMON_JSON"
  rm -f "$tmp_djson"
  trap - EXIT
fi

run runuser -u "$ORG_USER" -- env \
  "HOME=$ORG_HOME" \
  "XDG_RUNTIME_DIR=/run/user/$ORG_UID" \
  "DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$ORG_UID/bus" \
  systemctl --user enable docker.service
run runuser -u "$ORG_USER" -- env \
  "HOME=$ORG_HOME" \
  "XDG_RUNTIME_DIR=/run/user/$ORG_UID" \
  "DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$ORG_UID/bus" \
  systemctl --user restart docker.service

# Parent directories allow traversal (--x) for per-org users without exposing directory listings.
if [ -d "$RUNNER_DATA" ]; then
  run chmod o+x "$RUNNER_DATA"
else
  run install -d -m 0751 -o root -g root "$RUNNER_DATA"
fi
run install -d -m 0711 -o root -g root "$RUNNER_DATA/orgs"
run install -d -m 0750 -o "$ORG_USER" -g "$ORG_GROUP" \
  "$ORG_DATA_DIR" "$ORG_REPOS_DIR" "$ORG_WORKTREES_DIR"
run chown -R "$ORG_USER:$ORG_GROUP" "$ORG_DATA_DIR"
run chmod 0750 "$ORG_DATA_DIR" "$ORG_REPOS_DIR" "$ORG_WORKTREES_DIR"

if [ -d "$RUNNER_ETC" ]; then
  run chmod o+x "$RUNNER_ETC"
else
  run install -d -m 0751 -o root -g root "$RUNNER_ETC"
fi
run install -d -m 0711 -o root -g root "$RUNNER_ETC/orgs"
run install -d -m 0755 -o root -g root "$SYSTEMD_DIR" "$DROPIN_DIR"
run install -m 0644 -o root -g root "$SCRIPT_DIR/$TEMPLATE_UNIT" "$SYSTEMD_DIR/$TEMPLATE_UNIT"

render_worker_dropin_conf() {
  cat <<DROPIN_EOF
[Unit]
After=user@${ORG_UID}.service
Requires=user@${ORG_UID}.service

[Service]
User=${ORG_USER}
Group=${ORG_GROUP}
Environment=DOCKER_HOST=unix:///run/user/${ORG_UID}/docker.sock
BindPaths=/run/user/${ORG_UID}
ReadWritePaths=/run/user/${ORG_UID}
MemoryHigh=${WORKER_MEMORY_HIGH}
MemoryMax=${WORKER_MEMORY_MAX}
MemorySwapMax=0
CPUQuota=${WORKER_CPU_QUOTA}
TasksMax=${WORKER_TASKS_MAX}
DROPIN_EOF
}

[ -L "$DROPIN_FILE" ] && die_err "$DROPIN_FILE must not be a symlink"
if $DRY_RUN; then
  echo "DRY-RUN: write $DROPIN_FILE (User=$ORG_USER, Group=$ORG_GROUP, DOCKER_HOST=unix:///run/user/${ORG_UID}/docker.sock, BindPaths=/run/user/${ORG_UID}, After=/Requires=user@${ORG_UID}.service, mode 0644, owner root:root)"
  render_worker_dropin_conf | sed 's/^/DRY-RUN:   /'
else
  tmp_dropin="$(mktemp "${TMPDIR:-/tmp}/org-runner-user-conf.XXXXXX")"
  trap 'rm -f "$tmp_dropin"' EXIT
  render_worker_dropin_conf > "$tmp_dropin"
  install -m 0644 -o root -g root "$tmp_dropin" "$DROPIN_FILE"
  rm -f "$tmp_dropin"
  trap - EXIT
fi
run systemctl daemon-reload

# ---------- org env file (only when missing; never overwrite, never touch token file) ----------
render_org_env() {
  local src="$1"
  local tok_key="WORKER_API_TOKEN""_FILE"
  local relay_sock_dir="/run/user/${ORG_UID}/sdk-relay"
  local seen_tok=false seen_lbl=false seen_conc=false seen_repo=false seen_wt=false
  local seen_sdk_net=false seen_sdk_sock=false seen_sdk_port=false
  local line
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    case "$line" in
      "${tok_key}="*) printf '%s=%s\n' "$tok_key" "$ORG_TOKEN_PATH"; seen_tok=true ;;
      WORKER_LABEL=*) printf 'WORKER_LABEL=%s\n' "$LABEL"; seen_lbl=true ;;
      WORKER_CONCURRENCY=*) printf 'WORKER_CONCURRENCY=%s\n' "$CONCURRENCY"; seen_conc=true ;;
      CODING_RUNNER_REPO_ROOT=*) printf 'CODING_RUNNER_REPO_ROOT=%s\n' "$ORG_REPOS_DIR"; seen_repo=true ;;
      CODING_RUNNER_WORKTREE_ROOT=*) printf 'CODING_RUNNER_WORKTREE_ROOT=%s\n' "$ORG_WORKTREES_DIR"; seen_wt=true ;;
      SDK_AGENT_NETWORK=*) printf 'SDK_AGENT_NETWORK=none\n'; seen_sdk_net=true ;;
      SDK_AGENT_RELAY_SOCKET_DIR=*) printf 'SDK_AGENT_RELAY_SOCKET_DIR=%s\n' "$relay_sock_dir"; seen_sdk_sock=true ;;
      SDK_AGENT_RELAY_PORT=*) printf 'SDK_AGENT_RELAY_PORT=18080\n'; seen_sdk_port=true ;;
      *) printf '%s\n' "$line" ;;
    esac
  done < "$src"
  $seen_tok || printf '%s=%s\n' "$tok_key" "$ORG_TOKEN_PATH"
  $seen_lbl || printf 'WORKER_LABEL=%s\n' "$LABEL"
  $seen_conc || printf 'WORKER_CONCURRENCY=%s\n' "$CONCURRENCY"
  $seen_repo || printf 'CODING_RUNNER_REPO_ROOT=%s\n' "$ORG_REPOS_DIR"
  $seen_wt || printf 'CODING_RUNNER_WORKTREE_ROOT=%s\n' "$ORG_WORKTREES_DIR"
  $seen_sdk_net || printf 'SDK_AGENT_NETWORK=none\n'
  $seen_sdk_sock || printf 'SDK_AGENT_RELAY_SOCKET_DIR=%s\n' "$relay_sock_dir"
  $seen_sdk_port || printf 'SDK_AGENT_RELAY_PORT=18080\n'
}

if [ -e "$ORG_ENV" ]; then
  echo "keep existing $ORG_ENV (not read, not overwritten)"
  run chown "root:$ORG_GROUP" "$ORG_ENV"
  run chmod 0640 "$ORG_ENV"
elif $DRY_RUN; then
  echo "DRY-RUN: render $SCRIPT_DIR/remote-worker.env.example -> $ORG_ENV (mode 0640, owner root:$ORG_GROUP)"
else
  tmp_env="$(mktemp "${TMPDIR:-/tmp}/org-runner-env.XXXXXX")"
  trap 'rm -f "$tmp_env"' EXIT
  render_org_env "$SCRIPT_DIR/remote-worker.env.example" > "$tmp_env"
  install -m 0640 -o root -g "$ORG_GROUP" "$tmp_env" "$ORG_ENV"
  rm -f "$tmp_env"
  trap - EXIT
fi

if [ -L "$ORG_TOKEN_PATH" ]; then
  die_err "$ORG_TOKEN_PATH must not be a symlink"
elif [ -f "$ORG_TOKEN_PATH" ]; then
  run chown "$ORG_USER:$ORG_GROUP" "$ORG_TOKEN_PATH"
  run chmod 0400 "$ORG_TOKEN_PATH"
fi

cat <<EOF
Org runner provisioned (service NOT started; user ${ORG_USER}:${ORG_GROUP}, uid=${ORG_UID}, subuid_start=${ORG_SUBUID_START}; total concurrency ${projected_concurrency}/${GLOBAL_CAP}; slice MemoryMax=${ORG_MEMORY_MAX}, MemoryHigh=${ORG_MEMORY_HIGH}, CPUQuota=${ORG_CPU_QUOTA}, TasksMax=${ORG_TASKS_MAX}; worker MemoryMax=${WORKER_MEMORY_MAX}).
Next steps for the operator:
  1. Create an org runner credential on Control Center (prints token once):
       node packages/db/dist/admin-cli.js runner credential create ${ORG} ${LABEL} 90 <github_user_id> --max-concurrency ${CONCURRENCY}
  2. Write the token (without trailing newline) into ${ORG_TOKEN_PATH} (0400, owner ${ORG_USER}:${ORG_GROUP}):
       sudo install -m 0400 -o ${ORG_USER} -g ${ORG_GROUP} /dev/null ${ORG_TOKEN_PATH}
       # paste token safely without shell history (e.g. read -rs tok; printf '%s' "\$tok" | sudo tee ${ORG_TOKEN_PATH} >/dev/null)
  3. Review and edit ${ORG_ENV} (CONTROL_CENTER_URL, CODING_TEST_IMAGE, flags).
     Note (D6-7 with rootless Docker): rootless maps container UID 10001 to subuid_start+10000 (UNVERIFIED on VPS; worker computes base+10001 -> $((ORG_SUBUID_START - 1)) when CODING_TEST_SANDBOX_ENABLED=true).
  4. Apply host egress firewall for ${ORG_USER} if enabled (allowlist must include ghcr.io + registry CDN tcp/443 because rootless Docker pulls images as ${ORG_USER}, or pre-pull as ${ORG_USER}):
       sudo deploy/runner/host-egress-firewall.sh --allow-file /etc/aidevteam-runner/host-egress.allow --user ${ORG_USER} --apply
  5. Verify with preflight:
       sudo deploy/runner/preflight.sh --control-center-url https://<domain>/api --org ${ORG}
  6. Enable and start:
       sudo systemctl enable --now ${SERVICE_INSTANCE}
EOF
