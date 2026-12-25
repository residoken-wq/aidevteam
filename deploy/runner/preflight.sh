#!/usr/bin/env bash
# D6-6 preflight for the remote coding worker on the runner VPS. Read-only: writes nothing, starts nothing.
# The operator runs it (sudo) before each enablement level in docs/operations/D6_ENABLEMENT.md.
#
# Usage:
#   sudo deploy/runner/preflight.sh --control-center-url https://<host>[:port][/<prefix>] \
#        [--org <slug>] [--global-cap <N>] \
#        [--test-image ghcr.io/<owner>/aidevteam-runner@sha256:<64 hex>]
#   Example: --control-center-url https://<domain>/api --org acme
#
# Checks:
#   - without --org: docker has the runsc runtime and userns-remap enabled;
#   - with --org <slug>: per-org Linux user/group exists (distinct from shared RUNNER_USER and NOT in `docker` group),
#     systemd lingering is enabled, /etc/subuid & /etc/subgid ranges (>=65536) exist without overlap,
#     rootless Docker socket /run/user/<uid>/docker.sock is present and `docker info` (over that socket)
#     confirms `rootless` and the `runsc` runtime, systemd template has no `SupplementaryGroups=docker` or
#     `docker.service` dependency, drop-in user.conf sets numeric DOCKER_HOST, BindPaths/ReadWritePaths
#     for /run/user/<uid>, After/Requires=user@<uid>.service, and worker resource limits; per-org slice drop-in
#     /etc/systemd/system/user-<uid>.slice.d/50-aidevteam-limits.conf exists and `systemctl show` confirms
#     non-infinity MemoryMax, MemoryHigh, MemorySwapMax=0, CPUQuotaPerSecUSec, and TasksMax on both
#     user-<uid>.slice and aidevteam-remote-worker@<slug>.service;
#   - the installed release (current/node, current/app/dist/remote-worker-main.js) is in place;
#   - the worker token file: regular file, mode 0400, owner TARGET_USER (RUNNER_USER, or per-org user with --org), 32..256 bytes. Its content is NEVER read;
#   - the env file: mode 0640, group TARGET_USER. Only the flag keys and CODING_TEST_USERNS_UID_BASE are read; its value is never printed;
#   - with --org <slug>: org directories (repos, worktrees) exist with mode 0750 owned by per-org user:group,
#     token/env/workspace are unreadable by other orgs, org env has required keys pointing to org paths and token file,
#     no two orgs share directory/token/label/Linux user or overlap subuid/subgid ranges, and total runner concurrency <= --global-cap (default 3);
#   - Control Center answers GET /health/live;
#   - host egress firewall (D6-9): OUTPUT hook for TARGET_USER and final REJECT in AIDEV-RUNNER-HOST-OUT (v4/v6),
#     WARN when D-6 flags are off, FAIL when WORKER_REMOTE_PUBLISH_ENABLED=true or CODING_TEST_SANDBOX_ENABLED=true
#     (and with --org + sandbox, warns if no tcp/443 rule is present for rootless image pulls);
#   - with --test-image: the image runs under gVisor as UID 10001, rootfs read-only, no docker.sock, no network.
#
# Exit: 0 all checks pass, 1 at least one check failed, 2 bad arguments.
# Paths (overridable, same defaults as install-remote-worker.sh):
#   RUNNER_HOME [/opt/aidevteam-runner]  RUNNER_DATA [/srv/aidevteam-runner]
#   RUNNER_ETC [/etc/aidevteam-runner]   SYSTEMD_DIR [/etc/systemd/system]   RUNNER_USER [aidevrunner]
#   SUBUID_FILE [/etc/subuid]            SUBGID_FILE [/etc/subgid]
#   LINGER_DIR [/var/lib/systemd/linger] RUN_USER_DIR [/run/user]

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
RUNNER_HOME="${RUNNER_HOME:-/opt/aidevteam-runner}"
RUNNER_DATA="${RUNNER_DATA:-/srv/aidevteam-runner}"
RUNNER_ETC="${RUNNER_ETC:-/etc/aidevteam-runner}"
SYSTEMD_DIR="${SYSTEMD_DIR:-/etc/systemd/system}"
RUNNER_USER="${RUNNER_USER:-aidevrunner}"
SUBUID_FILE="${SUBUID_FILE:-/etc/subuid}"
SUBGID_FILE="${SUBGID_FILE:-/etc/subgid}"
LINGER_DIR="${LINGER_DIR:-/var/lib/systemd/linger}"
RUN_USER_DIR="${RUN_USER_DIR:-/run/user}"
USER_HOME_BASE="${USER_HOME_BASE:-/home}"
ORG=""
GLOBAL_CAP="3"

CC_URL=""
TEST_IMAGE=""

usage() { sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//' >&2; }
die_arg() { echo "ERROR: $1" >&2; exit 2; }

while [ $# -gt 0 ]; do
  case "$1" in
    --control-center-url) [ $# -ge 2 ] || die_arg "--control-center-url needs a value"; CC_URL="$2"; shift 2 ;;
    --test-image) [ $# -ge 2 ] || die_arg "--test-image needs a value"; TEST_IMAGE="$2"; shift 2 ;;
    --org) [ $# -ge 2 ] || die_arg "--org needs a value"; ORG="$2"; shift 2 ;;
    --global-cap) [ $# -ge 2 ] || die_arg "--global-cap needs a value"; GLOBAL_CAP="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) die_arg "unknown argument: $1" ;;
  esac
done

[ -n "$CC_URL" ] || die_arg "--control-center-url is required"
# https only (plain http only for loopback), optional path prefix, no '..', '//', credentials, query or fragment.
if [[ "$CC_URL" == *..* ]] || ! [[ "$CC_URL" =~ ^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[A-Za-z0-9._-]+)*/?$ || "$CC_URL" =~ ^http://(127\.0\.0\.1|localhost)(:[0-9]{1,5})?(/[A-Za-z0-9._-]+)*/?$ ]]; then
  die_arg "--control-center-url must be https://<host>[:port][/<prefix>] (http only for loopback), without '..', '//', credentials, query or fragment"
fi
CC_URL="${CC_URL%/}"
if [ -n "$TEST_IMAGE" ] && ! [[ "$TEST_IMAGE" =~ ^ghcr\.io/[a-z0-9][a-z0-9-]{0,38}/aidevteam-runner@sha256:[0-9a-f]{64}$ ]]; then
  die_arg "--test-image must be ghcr.io/<owner>/aidevteam-runner@sha256:<64 hex> (tags refused)"
fi
if [ -n "$ORG" ] && ! [[ "$ORG" =~ ^[a-z0-9][a-z0-9-]{1,62}$ ]]; then
  die_arg "--org must match ^[a-z0-9][a-z0-9-]{1,62}$"
fi
if ! [[ "$GLOBAL_CAP" =~ ^[1-9][0-9]*$ ]]; then
  die_arg "--global-cap must be a positive integer"
fi
if ! [[ "$RUNNER_USER" =~ ^[a-z_][a-z0-9_-]{0,31}$ ]]; then die_arg "RUNNER_USER is not a valid user name"; fi
for var in RUNNER_HOME RUNNER_DATA RUNNER_ETC SYSTEMD_DIR SUBUID_FILE SUBGID_FILE LINGER_DIR RUN_USER_DIR USER_HOME_BASE; do
  val="${!var}"
  if ! [[ "$val" =~ ^/[A-Za-z0-9._/-]+$ ]] || [[ "$val" == *..* ]]; then die_arg "$var must be a safe absolute path"; fi
done

ORG_USER=""
ORG_GROUP=""
if [ -n "$ORG" ]; then
  ORG_USER_LIB="$SCRIPT_DIR/org-user-lib.sh"
  [ -f "$ORG_USER_LIB" ] || die_arg "missing $(basename "$ORG_USER_LIB") next to this script"
  # shellcheck source=deploy/runner/org-user-lib.sh
  source "$ORG_USER_LIB"
  ORG_USER="$(org_linux_user "$ORG")" || die_arg "cannot derive Linux user for org '$ORG'"
  ORG_GROUP="$ORG_USER"
  TARGET_USER="$ORG_USER"
  TARGET_GROUP="$ORG_GROUP"
  TOKEN_FILE="$RUNNER_ETC/orgs/$ORG.token"
  ENV_FILE="$RUNNER_ETC/orgs/$ORG.env"
else
  TARGET_USER="$RUNNER_USER"
  TARGET_GROUP="$RUNNER_USER"
  TOKEN_FILE="$RUNNER_ETC/worker-token"
  ENV_FILE="$RUNNER_ETC/remote-worker.env"
fi

pass=0; fail=0; warn=0
ok()   { echo "PASS  $1"; pass=$((pass + 1)); }
bad()  { echo "FAIL  $1"; fail=$((fail + 1)); }
note() { echo "WARN  $1"; warn=$((warn + 1)); }

# ---------- docker daemon ----------
userns_enabled=false
org_uid=""
ORG_DOCKER_SOCK=""
if [ -n "$ORG" ]; then
  org_uid="$(id -u "$ORG_USER" 2>/dev/null || true)"
  if [[ "$org_uid" =~ ^[0-9]+$ ]]; then
    ORG_DOCKER_SOCK="${RUN_USER_DIR}/${org_uid}/docker.sock"
    export DOCKER_HOST="unix://${ORG_DOCKER_SOCK}"
    if [ -L "$ORG_DOCKER_SOCK" ]; then
      bad "rootless docker socket is a symlink: $ORG_DOCKER_SOCK"
    elif [ ! -e "$ORG_DOCKER_SOCK" ]; then
      bad "rootless docker socket missing: $ORG_DOCKER_SOCK (enable linger and start user docker.service for $ORG_USER)"
    elif [ "$RUN_USER_DIR" = "/run/user" ] && [ ! -S "$ORG_DOCKER_SOCK" ]; then
      bad "rootless docker socket is not a UNIX socket: $ORG_DOCKER_SOCK"
    else
      ok "rootless docker socket present: $ORG_DOCKER_SOCK"
    fi
  else
    bad "cannot resolve UID for $ORG_USER to check rootless docker socket"
  fi
fi

if ! command -v docker >/dev/null 2>&1; then
  bad "docker CLI not found"
elif [ -n "$ORG" ]; then
  if [ -z "$ORG_DOCKER_SOCK" ] || [ ! -e "$ORG_DOCKER_SOCK" ] || [ -L "$ORG_DOCKER_SOCK" ]; then
    bad "skipping rootless docker info: socket unavailable for $ORG_USER"
  else
    runtimes="$(docker info --format '{{json .Runtimes}}' 2>/dev/null || true)"
    if grep -q '"runsc"' <<<"$runtimes"; then ok "rootless docker ($ORG_USER) has the runsc runtime"; else bad "rootless docker ($ORG_USER) has no runsc runtime (~/.config/docker/daemon.json)"; fi
    secopts="$(docker info --format '{{json .SecurityOptions}}' 2>/dev/null || true)"
    if grep -qE 'name=rootless|"rootless"' <<<"$secopts"; then
      userns_enabled=true
      ok "rootless docker ($ORG_USER) is running in rootless userns mode"
    else
      bad "docker daemon at $ORG_DOCKER_SOCK is not running in rootless mode (SecurityOptions missing rootless)"
    fi
  fi
else
  runtimes="$(docker info --format '{{json .Runtimes}}' 2>/dev/null || true)"
  if grep -q '"runsc"' <<<"$runtimes"; then ok "docker has the runsc runtime"; else bad "docker has no runsc runtime (RUNNER_ISOLATION.md step 2)"; fi
  secopts="$(docker info --format '{{json .SecurityOptions}}' 2>/dev/null || true)"
  if grep -q 'name=userns' <<<"$secopts"; then
    userns_enabled=true
    ok "docker userns-remap is enabled"
  else
    bad "docker userns-remap is not enabled (RUNNER_ISOLATION.md step 2)"
  fi
fi

# ---------- installed release ----------
if [ -x "$RUNNER_HOME/current/node" ] && node_ver="$("$RUNNER_HOME/current/node" --version 2>/dev/null)"; then
  ok "installed node runs ($node_ver)"
else
  bad "installed node missing or not runnable: $RUNNER_HOME/current/node (run install-remote-worker.sh)"
fi
if [ -f "$RUNNER_HOME/current/app/dist/remote-worker-main.js" ]; then ok "remote worker entry point installed"; else bad "missing $RUNNER_HOME/current/app/dist/remote-worker-main.js"; fi

# ---------- worker token file (metadata only, content never read) ----------
if [ -L "$TOKEN_FILE" ]; then
  bad "worker token file is a symlink: $TOKEN_FILE"
elif [ ! -f "$TOKEN_FILE" ]; then
  bad "worker token file missing: $TOKEN_FILE (RUNNER_ISOLATION.md step 6)"
else
  read -r t_mode t_user t_size <<<"$(stat -c '%a %U %s' "$TOKEN_FILE" 2>/dev/null || echo '? ? 0')"
  if [ "$t_mode" = "400" ]; then ok "worker token file mode 0400"; else bad "worker token file mode is $t_mode, want 400 (no group/other access)"; fi
  if [ "$t_user" = "$TARGET_USER" ]; then ok "worker token file owned by $TARGET_USER"; else bad "worker token file owner is $t_user, want $TARGET_USER"; fi
  if [ -n "$ORG" ]; then
    t_group="$(stat -c '%G' "$TOKEN_FILE" 2>/dev/null || echo '?')"
    if [ "$t_group" = "$TARGET_GROUP" ]; then ok "worker token file group $TARGET_GROUP"; else bad "worker token file group is $t_group, want $TARGET_GROUP"; fi
  fi
  if [ "$t_size" -ge 32 ] 2>/dev/null && [ "$t_size" -le 257 ]; then ok "worker token file size plausible"; else bad "worker token file size $t_size bytes, want 32..256 (no trailing newline needed)"; fi
fi

# ---------- env file (only flag keys and CODING_TEST_USERNS_UID_BASE are read) ----------
publish="unknown"; sandbox="unknown"; sdk_agent_enabled="unknown"
if [ ! -f "$ENV_FILE" ] || [ -L "$ENV_FILE" ]; then
  bad "env file missing or a symlink: $ENV_FILE"
else
  read -r e_mode e_group <<<"$(stat -c '%a %G' "$ENV_FILE" 2>/dev/null || echo '? ?')"
  if [ "$e_mode" = "640" ]; then ok "env file mode 0640"; else bad "env file mode is $e_mode, want 0640 (no other access)"; fi
  if [ "$e_group" = "$TARGET_GROUP" ]; then ok "env file group $TARGET_GROUP"; else bad "env file group is $e_group, want $TARGET_GROUP"; fi
  if [ -n "$ORG" ]; then
    e_owner="$(stat -c '%U' "$ENV_FILE" 2>/dev/null || echo '?')"
    if [ "$e_owner" = "root" ]; then ok "env file owned by root"; else bad "env file owner is $e_owner, want root"; fi
  fi
  flag_value() { # last assignment of an exact key; only true/false are reported
    local v
    v="$(grep -E "^$1=" "$ENV_FILE" | tail -n 1 | cut -d= -f2- | tr -d '[:space:]"'"'" || true)"
    case "$v" in true|false) echo "$v" ;; "") echo "false" ;; *) echo "invalid" ;; esac
  }
  publish="$(flag_value WORKER_REMOTE_PUBLISH_ENABLED)"
  sandbox="$(flag_value CODING_TEST_SANDBOX_ENABLED)"
  sdk_agent_enabled="$(flag_value SDK_AGENT_ENABLED)"
  for pair in "WORKER_REMOTE_PUBLISH_ENABLED:$publish" "CODING_TEST_SANDBOX_ENABLED:$sandbox" "SDK_AGENT_ENABLED:$sdk_agent_enabled"; do
    if [ "${pair#*:}" = "invalid" ]; then bad "${pair%%:*} must be true or false"; else ok "${pair%%:*}=${pair#*:}"; fi
  done
  uid_base_raw="$(grep -E '^CODING_TEST_USERNS_UID_BASE=' "$ENV_FILE" | tail -n 1 | cut -d= -f2- | tr -d '[:space:]"'"'" || true)"
  if [ "$sandbox" = "true" ] && [ -z "$TEST_IMAGE" ]; then
    bad "CODING_TEST_SANDBOX_ENABLED=true: rerun with --test-image to verify the sandbox"
  fi
  if [ "$sandbox" = "true" ] && [ "$userns_enabled" = "true" ]; then
    if command -v setfacl >/dev/null 2>&1; then
      ok "setfacl is installed (for userns-remap worktree ACL)"
    else
      bad "setfacl not found (install package 'acl' for userns-remap worktree ACL)"
    fi
    if [ -z "$uid_base_raw" ]; then
      bad "CODING_TEST_USERNS_UID_BASE is missing in $ENV_FILE (required when CODING_TEST_SANDBOX_ENABLED=true with userns-remap)"
    elif ! [[ "$uid_base_raw" =~ ^[0-9]+$ ]] || [ "${#uid_base_raw}" -gt 10 ] || [ "$((10#$uid_base_raw + 10001))" -gt 4294967294 ]; then
      bad "CODING_TEST_USERNS_UID_BASE is invalid (must keep base + 10001 in 1..4294967294)"
    else
      ok "CODING_TEST_USERNS_UID_BASE is set"
    fi
  elif [ "$sandbox" = "false" ] && [ -n "$uid_base_raw" ]; then
    bad "CODING_TEST_USERNS_UID_BASE must be empty when CODING_TEST_SANDBOX_ENABLED=false"
  fi
fi

# ---------- per-org checks (MO-10, read-only) ----------
if [ -n "$ORG" ]; then
  normalize_path() {
    local p="$1"
    [ -n "$p" ] || return 0
    while [[ "$p" == */ && "$p" != "/" ]]; do p="${p%/}"; done
    if [ -L "$p" ] || [[ "$p" == *..* ]]; then
      if command -v realpath >/dev/null 2>&1; then
        realpath -m "$p" 2>/dev/null || printf '%s\n' "$p"
        return 0
      fi
    fi
    printf '%s\n' "$p"
  }
  paths_overlap() {
    local a="$1" b="$2"
    [ -n "$a" ] && [ -n "$b" ] || return 1
    [ "$a" = "$b" ] && return 0
    if [ "$a" = "/" ] || [ "$b" = "/" ]; then return 0; fi
    [[ "$a" == "$b/"* ]] && return 0
    [[ "$b" == "$a/"* ]] && return 0
    return 1
  }
  env_value() {
    local file="$1" key="$2" line val=""
    while IFS= read -r line || [ -n "$line" ]; do
      line="${line%$'\r'}"
      case "$line" in
        "${key}="*)
          val="${line#${key}=}"
          val="${val//\"/}"
          val="${val//\'/}"
          val="${val//[[:space:]]/}"
          ;;
      esac
    done < "$file"
    printf '%s\n' "$val"
  }

  systemd_ini_value() {
    local file="$1" key="$2" line val=""
    while IFS= read -r line || [ -n "$line" ]; do
      line="${line%$'\r'}"
      case "$line" in
        "${key}="*)
          val="${line#${key}=}"
          val="${val//[[:space:]]/}"
          ;;
      esac
    done < "$file"
    printf '%s\n' "$val"
  }

  # Per-org dedicated Linux user/group, no docker group, linger, subuid/subgid, systemd unit & drop-in (MO-10b / MO-10d)
  if [ "$ORG_USER" = "$RUNNER_USER" ] || [ "$ORG_USER" = "root" ]; then
    bad "per-org user '$ORG_USER' must not equal shared '$RUNNER_USER' or root"
  elif [[ "$org_uid" =~ ^[0-9]+$ ]]; then
    ok "per-org Linux user '$ORG_USER' exists (uid=$org_uid)"
    if org_pgrp="$(id -gn "$ORG_USER" 2>/dev/null || true)" && [ -n "$org_pgrp" ]; then
      if [ "$org_pgrp" = "$ORG_GROUP" ]; then
        ok "per-org primary group is $ORG_GROUP"
      else
        bad "per-org primary group is $org_pgrp, want $ORG_GROUP"
      fi
    fi
    org_groups="$(id -nG "$ORG_USER" 2>/dev/null || true)"
    if [[ " $org_groups " == *" docker "* ]]; then
      bad "per-org user '$ORG_USER' must NOT belong to the 'docker' group (root-equivalent)"
    else
      ok "per-org user '$ORG_USER' is not in the 'docker' group"
    fi
  else
    bad "per-org Linux user '$ORG_USER' does not exist (run deploy/runner/add-org-runner.sh --org $ORG)"
  fi

  # Systemd lingering check
  if [ -f "$LINGER_DIR/$ORG_USER" ]; then
    ok "systemd lingering enabled for $ORG_USER"
  elif [ "$LINGER_DIR" = "/var/lib/systemd/linger" ] && command -v loginctl >/dev/null 2>&1 \
       && [ "$(loginctl show-user "$ORG_USER" -p Linger --value 2>/dev/null || true)" = "yes" ]; then
    ok "systemd lingering enabled for $ORG_USER"
  else
    bad "systemd lingering missing for $ORG_USER (run loginctl enable-linger $ORG_USER)"
  fi

  # Subuid / subgid range checks (valid >= 65536 and non-overlapping)
  check_subid_for_user() {
    local file="$1" label="$2" target_user="$3"
    if [ -L "$file" ]; then
      bad "$label file is a symlink: $file"
      return 1
    elif [ ! -f "$file" ]; then
      bad "$label file missing: $file"
      return 1
    fi
    local rc=0
    awk -F: -v u="$target_user" '
      /^[[:space:]]*(#|$)/ { next }
      {
        if (NF != 3 || $2 !~ /^[0-9]+$/ || $3 !~ /^[1-9][0-9]*$/) exit 3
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
        exit 0
      }
    ' "$file" || rc=$?
    case "$rc" in
      0) ok "$label range for $target_user is valid (>=65536) and non-overlapping" ;;
      1) bad "$label entry missing for $target_user in $file" ;;
      3) bad "$label file malformed: $file" ;;
      4) bad "duplicate $target_user entries in $file" ;;
      5) bad "$label count for $target_user in $file is < 65536" ;;
      6) bad "$label range for $target_user overlaps another entry in $file" ;;
      *) bad "$label validation failed for $target_user (code=$rc)" ;;
    esac
  }
  check_subid_for_user "$SUBUID_FILE" "subuid" "$ORG_USER"
  check_subid_for_user "$SUBGID_FILE" "subgid" "$ORG_USER"

  TEMPLATE_UNIT_PATH="$SYSTEMD_DIR/aidevteam-remote-worker@.service"
  if [ -L "$TEMPLATE_UNIT_PATH" ]; then
    bad "template unit is a symlink: $TEMPLATE_UNIT_PATH"
  elif [ ! -f "$TEMPLATE_UNIT_PATH" ]; then
    bad "template unit missing: $TEMPLATE_UNIT_PATH"
  else
    tpl_user="$(systemd_ini_value "$TEMPLATE_UNIT_PATH" User)"
    tpl_group="$(systemd_ini_value "$TEMPLATE_UNIT_PATH" Group)"
    if [ "$tpl_user" = "aidevrunner-%i" ] && [ "$tpl_group" = "aidevrunner-%i" ]; then
      ok "template unit delegates User/Group per instance (aidevrunner-%i)"
    else
      bad "template unit User=$tpl_user Group=$tpl_group, want aidevrunner-%i (not shared $RUNNER_USER)"
    fi
    if grep -qE '^[[:space:]]*SupplementaryGroups=.*\bdocker\b' "$TEMPLATE_UNIT_PATH"; then
      bad "template unit must not set SupplementaryGroups=docker"
    else
      ok "template unit does not set SupplementaryGroups=docker"
    fi
    if grep -qE '^[[:space:]]*(After|Requires)=.*\bdocker\.service\b' "$TEMPLATE_UNIT_PATH"; then
      bad "template unit must not depend on system docker.service"
    else
      ok "template unit has no dependency on system docker.service"
    fi
    tpl_protect_home="$(systemd_ini_value "$TEMPLATE_UNIT_PATH" ProtectHome)"
    if [ "$tpl_protect_home" = "yes" ] || [ "$tpl_protect_home" = "true" ]; then
      bad "template unit ProtectHome=$tpl_protect_home blocks /run/user/<uid>/docker.sock (use ProtectHome=tmpfs)"
    else
      ok "template unit ProtectHome=$tpl_protect_home allows drop-in socket bind"
    fi
  fi

  DROPIN_FILE="$SYSTEMD_DIR/aidevteam-remote-worker@${ORG}.service.d/user.conf"
  if [ -L "$DROPIN_FILE" ]; then
    bad "systemd drop-in is a symlink: $DROPIN_FILE"
  elif [ ! -f "$DROPIN_FILE" ]; then
    bad "systemd drop-in missing: $DROPIN_FILE (run deploy/runner/add-org-runner.sh --org $ORG)"
  else
    read -r di_mode di_user <<<"$(stat -c '%a %U' "$DROPIN_FILE" 2>/dev/null || echo '? ?')"
    if [ "$di_user" = "root" ] && { [ "$di_mode" = "644" ] || [ "$di_mode" = "640" ] || [ "$di_mode" = "600" ] || [ "$di_mode" = "444" ] || [ "$di_mode" = "440" ] || [ "$di_mode" = "400" ]; }; then
      ok "systemd drop-in $DROPIN_FILE owned by root (mode $di_mode)"
    else
      bad "systemd drop-in $DROPIN_FILE permissions are $di_mode $di_user, want root and not group/world writable"
    fi
    di_cfg_user="$(systemd_ini_value "$DROPIN_FILE" User)"
    di_cfg_group="$(systemd_ini_value "$DROPIN_FILE" Group)"
    if [ "$di_cfg_user" = "$ORG_USER" ] && [ "$di_cfg_group" = "$ORG_GROUP" ]; then
      ok "systemd drop-in sets User=$ORG_USER Group=$ORG_GROUP"
    else
      bad "systemd drop-in sets User=$di_cfg_user Group=$di_cfg_group, want $ORG_USER:$ORG_GROUP"
    fi
    if grep -qE '^[[:space:]]*SupplementaryGroups=.*\bdocker\b' "$DROPIN_FILE"; then
      bad "systemd drop-in must not set SupplementaryGroups=docker"
    fi
    if [[ "$org_uid" =~ ^[0-9]+$ ]]; then
      expected_docker_host="DOCKER_HOST=unix:///run/user/${org_uid}/docker.sock"
      if grep -qE "^[[:space:]]*Environment=.*${expected_docker_host}([[:space:]]|$)" "$DROPIN_FILE"; then
        ok "systemd drop-in sets $expected_docker_host"
      else
        bad "systemd drop-in missing Environment=$expected_docker_host (note: %U expands to 0 in system units)"
      fi
      if grep -qE "^[[:space:]]*BindPaths=.*(/run/user/${org_uid})([[:space:]]|$)" "$DROPIN_FILE" \
         && grep -qE "^[[:space:]]*ReadWritePaths=.*(/run/user/${org_uid})([[:space:]]|$)" "$DROPIN_FILE"; then
        ok "systemd drop-in permits /run/user/${org_uid} via BindPaths/ReadWritePaths"
      else
        bad "systemd drop-in missing BindPaths/ReadWritePaths for /run/user/${org_uid}"
      fi
      if grep -qE "^[[:space:]]*After=.*\buser@${org_uid}\.service\b" "$DROPIN_FILE" \
         && grep -qE "^[[:space:]]*Requires=.*\buser@${org_uid}\.service\b" "$DROPIN_FILE"; then
        ok "systemd drop-in orders/requires user@${org_uid}.service"
      else
        bad "systemd drop-in missing After/Requires=user@${org_uid}.service"
      fi
    fi
  fi

  # Per-org systemd resource limits drop-ins and active `systemctl show` properties (MO-10e)
  check_limits_dropin_keys() {
    local label="$1"; shift
    local f line key val
    local v_mem_high="" v_mem_max="" v_swap_max="" v_cpu_quota="" v_tasks_max=""
    for f in "$@"; do
      [ -f "$f" ] && [ ! -L "$f" ] || continue
      while IFS= read -r line || [ -n "$line" ]; do
        line="${line%$'\r'}"
        case "$line" in
          MemoryHigh=*) v_mem_high="${line#MemoryHigh=}"; v_mem_high="${v_mem_high//[[:space:]]/}" ;;
          MemoryMax=*) v_mem_max="${line#MemoryMax=}"; v_mem_max="${v_mem_max//[[:space:]]/}" ;;
          MemorySwapMax=*) v_swap_max="${line#MemorySwapMax=}"; v_swap_max="${v_swap_max//[[:space:]]/}" ;;
          CPUQuota=*) v_cpu_quota="${line#CPUQuota=}"; v_cpu_quota="${v_cpu_quota//[[:space:]]/}" ;;
          TasksMax=*) v_tasks_max="${line#TasksMax=}"; v_tasks_max="${v_tasks_max//[[:space:]]/}" ;;
        esac
      done < "$f"
    done
    local missing=()
    for pair in "MemoryHigh:$v_mem_high" "MemoryMax:$v_mem_max" "CPUQuota:$v_cpu_quota" "TasksMax:$v_tasks_max"; do
      key="${pair%%:*}"; val="${pair#*:}"
      if [ -z "$val" ] || [ "$val" = "infinity" ]; then
        missing+=("$key")
      fi
    done
    if [ "$v_swap_max" != "0" ]; then
      missing+=("MemorySwapMax=0")
    fi
    if [ "${#missing[@]}" -eq 0 ]; then
      ok "$label drop-in sets MemoryHigh/MemoryMax/MemorySwapMax=0/CPUQuota/TasksMax"
    else
      bad "$label drop-in missing or infinity resource limit(s): ${missing[*]}"
    fi
  }

  check_systemctl_limits() {
    local unit="$1"
    if ! command -v systemctl >/dev/null 2>&1; then
      bad "systemctl not found (cannot check active resource limits for $unit)"
      return 1
    fi
    local show_out
    if ! show_out="$(systemctl show "$unit" -p MemoryMax -p MemoryHigh -p MemorySwapMax -p CPUQuotaPerSecUSec -p TasksMax 2>/dev/null)"; then
      bad "systemctl show failed for $unit"
      return 1
    fi
    local s_mem_max="" s_mem_high="" s_swap_max="" s_cpu="" s_tasks="" line
    while IFS= read -r line || [ -n "$line" ]; do
      line="${line%$'\r'}"
      case "$line" in
        MemoryMax=*) s_mem_max="${line#MemoryMax=}"; s_mem_max="${s_mem_max//[[:space:]]/}" ;;
        MemoryHigh=*) s_mem_high="${line#MemoryHigh=}"; s_mem_high="${s_mem_high//[[:space:]]/}" ;;
        MemorySwapMax=*) s_swap_max="${line#MemorySwapMax=}"; s_swap_max="${s_swap_max//[[:space:]]/}" ;;
        CPUQuotaPerSecUSec=*) s_cpu="${line#CPUQuotaPerSecUSec=}"; s_cpu="${s_cpu//[[:space:]]/}" ;;
        TasksMax=*) s_tasks="${line#TasksMax=}"; s_tasks="${s_tasks//[[:space:]]/}" ;;
      esac
    done <<< "$show_out"

    local bad_props=() pair key val
    for pair in "MemoryMax:$s_mem_max" "MemoryHigh:$s_mem_high" "CPUQuotaPerSecUSec:$s_cpu" "TasksMax:$s_tasks"; do
      key="${pair%%:*}"; val="${pair#*:}"
      if [ -z "$val" ] || [ "$val" = "infinity" ] || [ "$val" = "[notset]" ] || [ "$val" = "18446744073709551615" ] || [ "$val" = "0" ]; then
        bad_props+=("${key}=${val:-unset}")
      fi
    done
    if [ "$s_swap_max" != "0" ]; then
      bad_props+=("MemorySwapMax=${s_swap_max:-unset}")
    fi
    if [ "${#bad_props[@]}" -eq 0 ]; then
      ok "systemctl show $unit enforces non-infinity limits (MemoryMax=$s_mem_max, CPUQuotaPerSecUSec=$s_cpu, TasksMax=$s_tasks)"
    else
      bad "systemctl show $unit has unset/infinity resource limits: ${bad_props[*]}"
    fi
  }

  if [[ "$org_uid" =~ ^[0-9]+$ ]]; then
    SLICE_DROPIN_FILE="$SYSTEMD_DIR/user-${org_uid}.slice.d/50-aidevteam-limits.conf"
    if [ -L "$SLICE_DROPIN_FILE" ]; then
      bad "slice limits drop-in is a symlink: $SLICE_DROPIN_FILE"
    elif [ ! -f "$SLICE_DROPIN_FILE" ]; then
      bad "slice limits drop-in missing: $SLICE_DROPIN_FILE (run deploy/runner/add-org-runner.sh --org $ORG)"
    else
      read -r sd_mode sd_user <<<"$(stat -c '%a %U' "$SLICE_DROPIN_FILE" 2>/dev/null || echo '? ?')"
      if [ "$sd_user" = "root" ] && { [ "$sd_mode" = "644" ] || [ "$sd_mode" = "640" ] || [ "$sd_mode" = "600" ] || [ "$sd_mode" = "444" ] || [ "$sd_mode" = "440" ] || [ "$sd_mode" = "400" ]; }; then
        ok "slice limits drop-in $SLICE_DROPIN_FILE owned by root (mode $sd_mode)"
      else
        bad "slice limits drop-in $SLICE_DROPIN_FILE permissions are $sd_mode $sd_user, want root and not group/world writable"
      fi
      check_limits_dropin_keys "slice user-${org_uid}.slice" "$SLICE_DROPIN_FILE"
    fi
    check_systemctl_limits "user-${org_uid}.slice"
  fi

  WORKER_DROPIN_DIR="$SYSTEMD_DIR/aidevteam-remote-worker@${ORG}.service.d"
  if [ -d "$WORKER_DROPIN_DIR" ]; then
    worker_dropins=()
    for wd in "$WORKER_DROPIN_DIR/"*.conf; do
      [ -e "$wd" ] || continue
      if [ -L "$wd" ]; then
        bad "worker drop-in is a symlink: $wd"
      elif [ -f "$wd" ]; then
        worker_dropins+=("$wd")
      fi
    done
    if [ "${#worker_dropins[@]}" -gt 0 ]; then
      check_limits_dropin_keys "worker aidevteam-remote-worker@${ORG}.service" "${worker_dropins[@]}"
    fi
  fi
  check_systemctl_limits "aidevteam-remote-worker@${ORG}.service"

  for parent_dir in "$RUNNER_DATA" "$RUNNER_DATA/orgs" "$RUNNER_ETC" "$RUNNER_ETC/orgs"; do
    if [ -L "$parent_dir" ]; then
      bad "parent directory is a symlink: $parent_dir"
    elif [ -d "$parent_dir" ]; then
      read -r p_mode p_user <<<"$(stat -c '%a %U' "$parent_dir" 2>/dev/null || echo '? ?')"
      if [[ "$p_mode" =~ ^[0-7]{3,4}$ ]]; then
        p_other="${p_mode: -1}"
        if [ "$((p_other & 2))" -ne 0 ]; then
          bad "parent directory $parent_dir is world-writable (mode $p_mode)"
        elif [ "$p_user" != "$ORG_USER" ] && [ "$((p_other & 1))" -eq 0 ]; then
          bad "parent directory $parent_dir missing o+x traversal for per-org user (mode $p_mode)"
        else
          ok "parent directory $parent_dir traversal safe (mode $p_mode)"
        fi
      fi
    fi
  done

  ORG_DATA_DIR="$RUNNER_DATA/orgs/$ORG"
  ORG_REPOS_DIR="$ORG_DATA_DIR/repos"
  ORG_WORKTREES_DIR="$ORG_DATA_DIR/worktrees"
  EXPECTED_ORG_TOK_PATH="$RUNNER_ETC/orgs/$ORG.token"
  for org_dir in "$ORG_DATA_DIR" "$ORG_REPOS_DIR" "$ORG_WORKTREES_DIR"; do
    if [ -L "$org_dir" ]; then
      bad "org directory is a symlink: $org_dir"
    elif [ ! -d "$org_dir" ]; then
      bad "org directory missing: $org_dir"
    else
      read -r d_mode d_user d_group <<<"$(stat -c '%a %U %G' "$org_dir" 2>/dev/null || echo '? ? ?')"
      if [ "$d_mode" = "750" ] && [ "$d_user" = "$ORG_USER" ] && [ "$d_group" = "$ORG_GROUP" ]; then
        ok "org directory $org_dir (0750 $ORG_USER:$ORG_GROUP)"
      else
        bad "org directory $org_dir permissions are $d_mode $d_user:$d_group, want 750 $ORG_USER:$ORG_GROUP"
      fi
    fi
  done

  k_tok_file="WORKER_API_TOKEN""_FILE"
  if [ -f "$ENV_FILE" ] && [ ! -L "$ENV_FILE" ]; then
    for req_key in CONTROL_CENTER_URL "$k_tok_file" WORKER_LABEL WORKER_CONCURRENCY CODING_RUNNER_REPO_ROOT CODING_RUNNER_WORKTREE_ROOT; do
      req_val="$(env_value "$ENV_FILE" "$req_key")"
      if [ -n "$req_val" ]; then
        ok "org env defines $req_key"
      else
        bad "org env missing or empty key: $req_key"
      fi
    done

    org_tok_cfg="$(env_value "$ENV_FILE" "$k_tok_file")"
    org_lbl_cfg="$(env_value "$ENV_FILE" WORKER_LABEL)"
    org_conc_cfg="$(env_value "$ENV_FILE" WORKER_CONCURRENCY)"
    org_repo_cfg="$(env_value "$ENV_FILE" CODING_RUNNER_REPO_ROOT)"
    org_wt_cfg="$(env_value "$ENV_FILE" CODING_RUNNER_WORKTREE_ROOT)"

    if [ "$(normalize_path "$org_tok_cfg")" = "$(normalize_path "$EXPECTED_ORG_TOK_PATH")" ]; then
      ok "org env token path matches $EXPECTED_ORG_TOK_PATH"
    else
      bad "org env $k_tok_file does not point to $EXPECTED_ORG_TOK_PATH"
    fi
    if [ "$(normalize_path "$org_repo_cfg")" = "$(normalize_path "$ORG_REPOS_DIR")" ]; then
      ok "org env repo root points to $ORG_REPOS_DIR"
    else
      bad "org env CODING_RUNNER_REPO_ROOT does not point to $ORG_REPOS_DIR"
    fi
    if [ "$(normalize_path "$org_wt_cfg")" = "$(normalize_path "$ORG_WORKTREES_DIR")" ]; then
      ok "org env worktree root points to $ORG_WORKTREES_DIR"
    else
      bad "org env CODING_RUNNER_WORKTREE_ROOT does not point to $ORG_WORKTREES_DIR"
    fi
    if [[ "$org_lbl_cfg" =~ ^[A-Za-z0-9._:-]{1,100}$ ]]; then
      ok "org env WORKER_LABEL format valid"
    else
      bad "org env WORKER_LABEL is invalid"
    fi
    if [[ "$org_conc_cfg" =~ ^[12]$ ]]; then
      ok "org env WORKER_CONCURRENCY=$org_conc_cfg (1..2)"
    else
      bad "org env WORKER_CONCURRENCY must be 1 or 2"
    fi

    # SDK-2d: verify per-org sdk_agent private network isolation (--network none + UDS relay + --host-uds=open)
    org_home_dir="$USER_HOME_BASE/$ORG_USER"
    if [ "$USER_HOME_BASE" = "/home" ] && command -v getent >/dev/null 2>&1; then
      passwd_home="$(getent passwd "$ORG_USER" 2>/dev/null | cut -d: -f6 || true)"
      if [ -n "$passwd_home" ] && [ "$passwd_home" != "/" ] && [ "$passwd_home" != "/nonexistent" ]; then
        org_home_dir="$passwd_home"
      fi
    fi
    org_daemon_json="$org_home_dir/.config/docker/daemon.json"
    sdk_net="$(env_value "$ENV_FILE" SDK_AGENT_NETWORK)"
    sdk_sock_dir="$(env_value "$ENV_FILE" SDK_AGENT_RELAY_SOCKET_DIR)"
    sdk_relay_port="$(env_value "$ENV_FILE" SDK_AGENT_RELAY_PORT)"
    sdk_img="$(env_value "$ENV_FILE" SDK_AGENT_IMAGE)"

    if [ "$sdk_agent_enabled" = "true" ]; then
      if [ "$sdk_net" = "none" ]; then
        ok "sdk_agent uses --network none (isolated from shared org egress allowlist)"
      else
        bad "SDK_AGENT_NETWORK='${sdk_net:-unset}' allows shared org egress allowlist under rootless Docker; must be 'none' with UDS relay (SDK-2d)"
      fi

      if [ -z "$sdk_sock_dir" ]; then
        bad "SDK_AGENT_RELAY_SOCKET_DIR is missing (required when SDK_AGENT_ENABLED=true)"
      elif [ -L "$sdk_sock_dir" ]; then
        bad "SDK_AGENT_RELAY_SOCKET_DIR is a symlink: $sdk_sock_dir"
      elif ! [[ "$sdk_sock_dir" =~ ^/[A-Za-z0-9._/-]+$ ]] || [[ "$sdk_sock_dir" == *..* ]]; then
        bad "SDK_AGENT_RELAY_SOCKET_DIR must be a safe absolute path"
      elif [ "${#sdk_sock_dir}" -gt 83 ]; then
        bad "SDK_AGENT_RELAY_SOCKET_DIR exceeds safe sun_path budget (${#sdk_sock_dir} > 83 bytes)"
      elif [[ "$org_uid" =~ ^[0-9]+$ ]] && ! paths_overlap "$(normalize_path "$sdk_sock_dir")" "$(normalize_path "/run/user/${org_uid}")" \
           && ! paths_overlap "$(normalize_path "$sdk_sock_dir")" "$(normalize_path "${RUN_USER_DIR}/${org_uid}")" \
           && ! paths_overlap "$(normalize_path "$sdk_sock_dir")" "$(normalize_path "$ORG_DATA_DIR")"; then
        bad "SDK_AGENT_RELAY_SOCKET_DIR must be scoped inside /run/user/${org_uid} or $ORG_DATA_DIR"
      else
        ok "SDK_AGENT_RELAY_SOCKET_DIR configured and scoped to org"
      fi

      if [ -n "$sdk_relay_port" ] && { ! [[ "$sdk_relay_port" =~ ^[0-9]+$ ]] || [ "$sdk_relay_port" -lt 1024 ] || [ "$sdk_relay_port" -gt 65535 ]; }; then
        bad "SDK_AGENT_RELAY_PORT must be an integer in 1024..65535"
      else
        ok "SDK_AGENT_RELAY_PORT=${sdk_relay_port:-18080} valid"
      fi

      if [[ "$sdk_img" =~ ^ghcr\.io/[a-z0-9][a-z0-9-]{0,38}/aidevteam-runner@sha256:[0-9a-f]{64}$ ]]; then
        ok "SDK_AGENT_IMAGE pinned by digest"
      else
        bad "SDK_AGENT_IMAGE must be pinned by digest (ghcr.io/<owner>/aidevteam-runner@sha256:<64 hex>)"
      fi

      if [ -L "$org_daemon_json" ] || [ ! -f "$org_daemon_json" ]; then
        bad "rootless daemon.json missing or symlink: $org_daemon_json (needed for --host-uds=open)"
      elif ! grep -q '"runsc"' "$org_daemon_json"; then
        bad "rootless daemon.json missing runsc runtime: $org_daemon_json"
      elif grep -q '"--host-uds=open"' "$org_daemon_json" && ! grep -qE '"--host-uds=(all|create|none)"' "$org_daemon_json"; then
        ok "rootless daemon.json configures runsc with minimal --host-uds=open"
      else
        bad "rootless daemon.json must configure --host-uds=open (minimal) for sdk_agent UDS relay: $org_daemon_json"
      fi
    else
      if [ -n "$sdk_net" ] && [ "$sdk_net" != "none" ]; then
        note "SDK_AGENT_NETWORK is '$sdk_net'; switch to 'none' + SDK_AGENT_RELAY_SOCKET_DIR before enabling SDK_AGENT_ENABLED=true"
      fi
      if [ -n "$sdk_sock_dir" ] && [ -L "$sdk_sock_dir" ]; then
        bad "SDK_AGENT_RELAY_SOCKET_DIR is a symlink: $sdk_sock_dir"
      fi
    fi
  fi

  # Cross-org isolation and global concurrency cap across legacy + all org envs.
  env_files=()
  if [ -f "$RUNNER_ETC/remote-worker.env" ] && [ ! -L "$RUNNER_ETC/remote-worker.env" ]; then
    env_files+=("$RUNNER_ETC/remote-worker.env")
  fi
  if [ -d "$RUNNER_ETC/orgs" ]; then
    for f in "$RUNNER_ETC/orgs/"*.env; do
      [ -e "$f" ] || continue
      if [ -L "$f" ]; then
        bad "org env file is a symlink: $f"
      elif [ -f "$f" ]; then
        env_files+=("$f")
      fi
    done
  fi

  total_concurrency=0
  isolation_conflict=false
  names=() repos=() wts=() toks=() lbls=() users=() cfg_users=() sdk_socks=()
  for ef in "${env_files[@]}"; do
    ef_name="$(basename "$ef")"
    c_val="$(env_value "$ef" WORKER_CONCURRENCY)"
    if [ -z "$c_val" ]; then
      c_val="1"
    fi
    if [[ "$c_val" =~ ^[1-9][0-9]*$ ]]; then
      total_concurrency=$((total_concurrency + c_val))
    else
      bad "invalid WORKER_CONCURRENCY in $ef"
    fi
    ef_tok="$(normalize_path "$(env_value "$ef" "$k_tok_file")")"
    ef_user=""
    ef_cfg_user=""
    if [ "$ef" != "$RUNNER_ETC/remote-worker.env" ]; then
      ef_slug="${ef_name%.env}"
      ef_user="$(org_linux_user "$ef_slug" 2>/dev/null || true)"
      if [ -z "$ef_user" ] || [ "$ef_user" = "$RUNNER_USER" ] || [ "$ef_user" = "root" ]; then
        bad "org isolation violation: invalid derived user '$ef_user' for $ef_name"
        isolation_conflict=true
      else
        ef_groups="$(id -nG "$ef_user" 2>/dev/null || true)"
        if [[ " $ef_groups " == *" docker "* ]]; then
          bad "org isolation violation: $ef_name user '$ef_user' belongs to 'docker' group"
          isolation_conflict=true
        fi
      fi
      ef_dropin="$SYSTEMD_DIR/aidevteam-remote-worker@${ef_slug}.service.d/user.conf"
      if [ -f "$ef_dropin" ] && [ ! -L "$ef_dropin" ]; then
        ef_cfg_user="$(systemd_ini_value "$ef_dropin" User)"
        if [ "$ef_cfg_user" = "$RUNNER_USER" ] || [ "$ef_cfg_user" = "root" ]; then
          bad "org isolation violation: $ef_name drop-in uses shared/root user '$ef_cfg_user'"
          isolation_conflict=true
        elif [ -n "$ef_user" ] && [ "$ef_cfg_user" != "$ef_user" ]; then
          bad "org isolation violation: $ef_name drop-in user '$ef_cfg_user' != expected '$ef_user'"
          isolation_conflict=true
        fi
      else
        ef_cfg_user="$ef_user"
      fi

      # Verify each org's env and token files are not readable by other org users.
      read -r ef_mode ef_grp <<<"$(stat -c '%a %G' "$ef" 2>/dev/null || echo '? ?')"
      if [ "$ef_mode" != "640" ] || { [ -n "$ef_user" ] && [ "$ef_grp" != "$ef_user" ]; }; then
        bad "org isolation violation: $ef permissions are $ef_mode group=$ef_grp, want 640 group=$ef_user"
        isolation_conflict=true
      fi
      if [ -n "$ef_tok" ] && [ -L "$ef_tok" ]; then
        bad "org isolation violation: token file for $ef_name is a symlink: $ef_tok"
        isolation_conflict=true
      elif [ -n "$ef_tok" ] && [ -f "$ef_tok" ]; then
        read -r et_mode et_user et_grp <<<"$(stat -c '%a %U %G' "$ef_tok" 2>/dev/null || echo '? ? ?')"
        if [ "$et_mode" != "400" ] || { [ -n "$ef_user" ] && { [ "$et_user" != "$ef_user" ] || [ "$et_grp" != "$ef_user" ]; }; }; then
          bad "org isolation violation: token $ef_tok readable or wrong owner ($et_mode $et_user:$et_grp, want 400 $ef_user:$ef_user)"
          isolation_conflict=true
        fi
      fi
    else
      ef_user="$RUNNER_USER"
      ef_cfg_user="$RUNNER_USER"
    fi

    names+=("$ef_name")
    repos+=("$(normalize_path "$(env_value "$ef" CODING_RUNNER_REPO_ROOT)")")
    wts+=("$(normalize_path "$(env_value "$ef" CODING_RUNNER_WORKTREE_ROOT)")")
    toks+=("$ef_tok")
    lbls+=("$(env_value "$ef" WORKER_LABEL)")
    users+=("$ef_user")
    cfg_users+=("$ef_cfg_user")
    sdk_socks+=("$(normalize_path "$(env_value "$ef" SDK_AGENT_RELAY_SOCKET_DIR)")")
  done

  n_envs="${#names[@]}"
  for ((i = 0; i < n_envs; i++)); do
    for ((j = i + 1; j < n_envs; j++)); do
      if paths_overlap "${repos[$i]}" "${repos[$j]}"; then
        bad "org isolation violation: ${names[$i]} and ${names[$j]} share or nest CODING_RUNNER_REPO_ROOT"
        isolation_conflict=true
      fi
      if paths_overlap "${wts[$i]}" "${wts[$j]}"; then
        bad "org isolation violation: ${names[$i]} and ${names[$j]} share or nest CODING_RUNNER_WORKTREE_ROOT"
        isolation_conflict=true
      fi
      if paths_overlap "${repos[$i]}" "${wts[$j]}" || paths_overlap "${wts[$i]}" "${repos[$j]}"; then
        bad "org isolation violation: ${names[$i]} and ${names[$j]} overlap repo and worktree roots"
        isolation_conflict=true
      fi
      if [ -n "${toks[$i]}" ] && [ "${toks[$i]}" = "${toks[$j]}" ]; then
        bad "org isolation violation: ${names[$i]} and ${names[$j]} share $k_tok_file"
        isolation_conflict=true
      fi
      if [ -n "${lbls[$i]}" ] && [ "${lbls[$i]}" = "${lbls[$j]}" ]; then
        bad "org isolation violation: ${names[$i]} and ${names[$j]} share WORKER_LABEL"
        isolation_conflict=true
      fi
      if [ -n "${users[$i]}" ] && [ "${users[$i]}" = "${users[$j]}" ]; then
        bad "org isolation violation: ${names[$i]} and ${names[$j]} share Linux user '${users[$i]}'"
        isolation_conflict=true
      fi
      if [ -n "${cfg_users[$i]}" ] && [ "${cfg_users[$i]}" = "${cfg_users[$j]}" ]; then
        bad "org isolation violation: ${names[$i]} and ${names[$j]} share configured Linux user '${cfg_users[$i]}'"
        isolation_conflict=true
      fi
      if [ -n "${sdk_socks[$i]}" ] && [ -n "${sdk_socks[$j]}" ] && paths_overlap "${sdk_socks[$i]}" "${sdk_socks[$j]}"; then
        bad "org isolation violation: ${names[$i]} and ${names[$j]} share or overlap SDK_AGENT_RELAY_SOCKET_DIR"
        isolation_conflict=true
      fi
    done
  done
  if ! $isolation_conflict; then
    ok "org isolation verified across $n_envs runner config(s)"
  fi

  if [ "$total_concurrency" -le "$GLOBAL_CAP" ]; then
    ok "total runner concurrency $total_concurrency <= global cap $GLOBAL_CAP"
  else
    bad "total runner concurrency $total_concurrency exceeds global cap $GLOBAL_CAP"
  fi
fi

# ---------- Control Center ----------
if ! command -v curl >/dev/null 2>&1; then
  bad "curl not found"
elif curl -fsS --max-time 10 --proto '=https,http' --max-redirs 0 -o /dev/null "$CC_URL/health/live" 2>/dev/null; then
  ok "Control Center reachable ($CC_URL/health/live)"
else
  bad "Control Center not reachable at $CC_URL/health/live (host egress firewall, DNS, TLS?)"
fi

# ---------- host egress firewall (D6-9, read-only; never prints allowlist IPs) ----------
fw_issue() {
  if [ "$publish" = "true" ] || [ "$sandbox" = "true" ] || [ "$sdk_agent_enabled" = "true" ]; then
    bad "$1"
  else
    note "$1"
  fi
}

runner_uid="$(id -u "$TARGET_USER" 2>/dev/null || true)"
if ! [[ "$runner_uid" =~ ^[0-9]+$ ]]; then
  fw_issue "host egress firewall: cannot resolve UID for $TARGET_USER"
else
  check_host_fw() {
    local label="$1" tool="$2"
    if ! command -v "$tool" >/dev/null 2>&1; then
      fw_issue "host egress $label firewall: $tool not found"
      return
    fi
    if "$tool" -C OUTPUT -m owner --uid-owner "$runner_uid" -j AIDEV-RUNNER-HOST-OUT >/dev/null 2>&1; then
      ok "host egress $label firewall hook present in OUTPUT"
    else
      fw_issue "host egress $label firewall hook missing in OUTPUT (run deploy/runner/host-egress-firewall.sh)"
    fi
    local last_rule
    last_rule="$("$tool" -S AIDEV-RUNNER-HOST-OUT 2>/dev/null | grep -E '^-A AIDEV-RUNNER-HOST-OUT ' | tail -n 1 || true)"
    if grep -qE '^-A AIDEV-RUNNER-HOST-OUT .*-j REJECT([[:space:]]|$)' <<<"$last_rule"; then
      ok "host egress $label firewall chain ends with REJECT"
    else
      fw_issue "host egress $label firewall chain AIDEV-RUNNER-HOST-OUT missing final REJECT rule"
    fi
  }
  check_host_fw "IPv4" iptables
  check_host_fw "IPv6" ip6tables
  if [ -n "$ORG" ] && { [ "$sandbox" = "true" ] || [ -n "$TEST_IMAGE" ]; }; then
    if command -v iptables >/dev/null 2>&1 && iptables -C OUTPUT -m owner --uid-owner "$runner_uid" -j AIDEV-RUNNER-HOST-OUT >/dev/null 2>&1; then
      if iptables -S AIDEV-RUNNER-HOST-OUT 2>/dev/null | grep -qE '^-A AIDEV-RUNNER-HOST-OUT .*-p tcp .*--dport 443 .*-j ACCEPT'; then
        ok "host egress IPv4 chain includes tcp/443 rule (required for rootless $ORG_USER registry pulls)"
      else
        note "host egress IPv4 chain has no tcp/443 rule; rootless Docker pulls images as $ORG_USER so allowlist needs ghcr.io/CDN or pre-pull image"
      fi
    fi
  fi
fi

# ---------- test image under gVisor (checklist §4 items 1-4 + no network) ----------
if [ -n "$TEST_IMAGE" ] && command -v docker >/dev/null 2>&1; then
  sbx() { docker run --rm --runtime runsc --network none --read-only "$@"; }
  out="$(sbx --entrypoint dmesg "$TEST_IMAGE" 2>&1 || true)"
  if grep -q 'gVisor' <<<"$out"; then ok "test image runs under gVisor"; else bad "could not confirm gVisor (dmesg has no gVisor line)"; fi
  out="$(sbx --entrypoint id "$TEST_IMAGE" -u 2>/dev/null || true)"
  if [ "$out" = "10001" ]; then ok "test image runs as UID 10001"; else bad "test image UID is '$out', want 10001"; fi
  if sbx --entrypoint touch "$TEST_IMAGE" /preflight-probe >/dev/null 2>&1; then bad "rootfs is writable"; else ok "rootfs is read-only"; fi
  if sbx --entrypoint test "$TEST_IMAGE" -e /var/run/docker.sock >/dev/null 2>&1; then bad "docker.sock visible in the sandbox"; else ok "no docker.sock in the sandbox"; fi
  # 192.0.2.1 is TEST-NET-1 (RFC 5737): never a real host.
  net_js="const s=require('net').connect(443,'192.0.2.1');s.on('connect',()=>process.exit(0));s.on('error',()=>process.exit(1));setTimeout(()=>process.exit(1),3000)"
  if sbx --entrypoint node "$TEST_IMAGE" -e "$net_js" >/dev/null 2>&1; then bad "sandbox with --network none reached the network"; else ok "sandbox has no network"; fi
elif [ -z "$TEST_IMAGE" ]; then
  note "--test-image not given: sandbox checks skipped (needed before CODING_TEST_SANDBOX_ENABLED=true)"
fi

echo
echo "Summary: $pass passed, $fail failed, $warn warnings. Flags: publish=$publish sandbox=$sandbox sdk_agent=$sdk_agent_enabled"
if [ "$fail" -eq 0 ]; then echo "PREFLIGHT PASS"; exit 0; fi
echo "PREFLIGHT FAIL"; exit 1
