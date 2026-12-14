#!/usr/bin/env bash
# D6-6 preflight for the remote coding worker on the runner VPS. Read-only: writes nothing, starts nothing.
# The operator runs it (sudo) before each enablement level in docs/operations/D6_ENABLEMENT.md.
#
# Usage:
#   sudo deploy/runner/preflight.sh --control-center-url https://<host>[:port][/<prefix>] \
#        [--test-image ghcr.io/<owner>/aidevteam-runner@sha256:<64 hex>]
#   Example: --control-center-url https://<domain>/api
#
# Checks:
#   - docker has the runsc runtime and userns-remap enabled;
#   - the installed release (current/node, current/app/dist/remote-worker-main.js) is in place;
#   - the worker token file: regular file, mode 0400, owner RUNNER_USER, 32..256 bytes. Its content is NEVER read;
#   - the env file: mode 0640, group RUNNER_USER. Only the flag keys and CODING_TEST_USERNS_UID_BASE are read; its value is never printed;
#   - Control Center answers GET /health/live;
#   - host egress firewall (D6-9): OUTPUT hook for RUNNER_USER and final REJECT in AIDEV-RUNNER-HOST-OUT (v4/v6),
#     WARN when D-6 flags are off, FAIL when WORKER_REMOTE_PUBLISH_ENABLED=true or CODING_TEST_SANDBOX_ENABLED=true;
#   - with --test-image: the image runs under gVisor as UID 10001, rootfs read-only, no docker.sock, no network.
#
# Exit: 0 all checks pass, 1 at least one check failed, 2 bad arguments.
# Paths (overridable, same defaults as install-remote-worker.sh):
#   RUNNER_HOME [/opt/aidevteam-runner]  RUNNER_ETC [/etc/aidevteam-runner]  RUNNER_USER [aidevrunner]

set -uo pipefail

RUNNER_HOME="${RUNNER_HOME:-/opt/aidevteam-runner}"
RUNNER_ETC="${RUNNER_ETC:-/etc/aidevteam-runner}"
RUNNER_USER="${RUNNER_USER:-aidevrunner}"
TOKEN_FILE="$RUNNER_ETC/worker-token"
ENV_FILE="$RUNNER_ETC/remote-worker.env"

CC_URL=""
TEST_IMAGE=""

usage() { sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//' >&2; }
die_arg() { echo "ERROR: $1" >&2; exit 2; }

while [ $# -gt 0 ]; do
  case "$1" in
    --control-center-url) [ $# -ge 2 ] || die_arg "--control-center-url needs a value"; CC_URL="$2"; shift 2 ;;
    --test-image) [ $# -ge 2 ] || die_arg "--test-image needs a value"; TEST_IMAGE="$2"; shift 2 ;;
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
if ! [[ "$RUNNER_USER" =~ ^[a-z_][a-z0-9_-]{0,31}$ ]]; then die_arg "RUNNER_USER is not a valid user name"; fi
for var in RUNNER_HOME RUNNER_ETC; do
  val="${!var}"
  if ! [[ "$val" =~ ^/[A-Za-z0-9._/-]+$ ]] || [[ "$val" == *..* ]]; then die_arg "$var must be a safe absolute path"; fi
done

pass=0; fail=0; warn=0
ok()   { echo "PASS  $1"; pass=$((pass + 1)); }
bad()  { echo "FAIL  $1"; fail=$((fail + 1)); }
note() { echo "WARN  $1"; warn=$((warn + 1)); }

# ---------- docker daemon ----------
userns_enabled=false
if ! command -v docker >/dev/null 2>&1; then
  bad "docker CLI not found"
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
  if [ "$t_mode" = "400" ]; then ok "worker token file mode 0400"; else bad "worker token file mode is $t_mode, want 400"; fi
  if [ "$t_user" = "$RUNNER_USER" ]; then ok "worker token file owned by $RUNNER_USER"; else bad "worker token file owner is $t_user, want $RUNNER_USER"; fi
  if [ "$t_size" -ge 32 ] 2>/dev/null && [ "$t_size" -le 257 ]; then ok "worker token file size plausible"; else bad "worker token file size $t_size bytes, want 32..256 (no trailing newline needed)"; fi
fi

# ---------- env file (only flag keys and CODING_TEST_USERNS_UID_BASE are read) ----------
publish="unknown"; sandbox="unknown"
if [ ! -f "$ENV_FILE" ] || [ -L "$ENV_FILE" ]; then
  bad "env file missing or a symlink: $ENV_FILE"
else
  read -r e_mode e_group <<<"$(stat -c '%a %G' "$ENV_FILE" 2>/dev/null || echo '? ?')"
  if [ "$e_mode" = "640" ]; then ok "env file mode 0640"; else bad "env file mode is $e_mode, want 640"; fi
  if [ "$e_group" = "$RUNNER_USER" ]; then ok "env file group $RUNNER_USER"; else bad "env file group is $e_group, want $RUNNER_USER"; fi
  flag_value() { # last assignment of an exact key; only true/false are reported
    local v
    v="$(grep -E "^$1=" "$ENV_FILE" | tail -n 1 | cut -d= -f2- | tr -d '[:space:]"'"'" || true)"
    case "$v" in true|false) echo "$v" ;; "") echo "false" ;; *) echo "invalid" ;; esac
  }
  publish="$(flag_value WORKER_REMOTE_PUBLISH_ENABLED)"
  sandbox="$(flag_value CODING_TEST_SANDBOX_ENABLED)"
  for pair in "WORKER_REMOTE_PUBLISH_ENABLED:$publish" "CODING_TEST_SANDBOX_ENABLED:$sandbox"; do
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
  if [ "$publish" = "true" ] || [ "$sandbox" = "true" ]; then
    bad "$1"
  else
    note "$1"
  fi
}

runner_uid="$(id -u "$RUNNER_USER" 2>/dev/null || true)"
if ! [[ "$runner_uid" =~ ^[0-9]+$ ]]; then
  fw_issue "host egress firewall: cannot resolve UID for $RUNNER_USER"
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
echo "Summary: $pass passed, $fail failed, $warn warnings. Flags: publish=$publish sandbox=$sandbox"
if [ "$fail" -eq 0 ]; then echo "PREFLIGHT PASS"; exit 0; fi
echo "PREFLIGHT FAIL"; exit 1
