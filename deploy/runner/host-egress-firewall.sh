#!/usr/bin/env bash
# Host-level egress firewall for the remote coding worker process running on the runner VPS host
# under a dedicated user (default: aidevrunner, D6-9).
#
# Uses OUTPUT + `-m owner --uid-owner <uid>` (IPv4 and IPv6) with chain AIDEV-RUNNER-HOST-OUT.
# Unlike deploy/runner-firewall.sh (which filters container traffic via DOCKER-USER/INPUT and
# blocks all RFC1918), this script filters the host worker process itself and allows only explicit
# IPv4/CIDR + proto + port entries (Control Center may live in a private network).
#
# Usage:
#   host-egress-firewall.sh --allow-file <path> [--user <name>] (--dry-run | --apply | --remove)
#   host-egress-firewall.sh [--user <name>] --remove
#
# Exit codes:
#   0  success
#   1  runtime error applying/removing rules (or missing root for --apply/--remove)
#   2  invalid arguments or invalid allowlist

set -euo pipefail

ALLOW_FILE=""
TARGET_USER="aidevrunner"
MODE=""
CHAIN="AIDEV-RUNNER-HOST-OUT"

usage() {
  sed -n '11,17p' "$0" | sed 's/^# \{0,1\}//' >&2
}

die_arg() {
  echo "ERROR: $1" >&2
  exit 2
}

die_runtime() {
  echo "ERROR: $1" >&2
  exit 1
}

# Validation helpers copied from deploy/runner-firewall.sh (kept self-contained so
# deploy/runner-firewall.sh and its existing tests remain untouched).
validate_ipv4() {
  local ip="$1"
  local IFS='.'
  local -a octets
  read -r -a octets <<< "$ip"
  if [ "${#octets[@]}" -ne 4 ]; then
    return 1
  fi
  for octet in "${octets[@]}"; do
    if ! [[ "$octet" =~ ^[0-9]+$ ]]; then
      return 1
    fi
    if [ "${#octet}" -gt 1 ] && [[ "$octet" =~ ^0 ]]; then
      return 1
    fi
    if [ "$octet" -lt 0 ] || [ "$octet" -gt 255 ]; then
      return 1
    fi
  done
  return 0
}

validate_cidr_or_ip() {
  local target="$1"
  if [[ "$target" == *"/"* ]]; then
    local ip="${target%%/*}"
    local prefix="${target##*/}"
    if ! validate_ipv4 "$ip"; then
      return 1
    fi
    if ! [[ "$prefix" =~ ^[0-9]+$ ]]; then
      return 1
    fi
    if [ "${#prefix}" -gt 1 ] && [[ "$prefix" =~ ^0 ]]; then
      return 1
    fi
    if [ "$prefix" -lt 0 ] || [ "$prefix" -gt 32 ]; then
      return 1
    fi
    return 0
  else
    validate_ipv4 "$target"
  fi
}

validate_port() {
  local port="$1"
  if ! [[ "$port" =~ ^[0-9]+$ ]]; then
    return 1
  fi
  if [ "${#port}" -gt 1 ] && [[ "$port" =~ ^0 ]]; then
    return 1
  fi
  if [ "$port" -lt 1 ] || [ "$port" -gt 65535 ]; then
    return 1
  fi
  return 0
}

validate_proto() {
  local proto="$1"
  local p
  p="$(echo "$proto" | tr '[:upper:]' '[:lower:]')"
  if [ "$p" = "tcp" ] || [ "$p" = "udp" ]; then
    echo "$p"
    return 0
  fi
  return 1
}

while [ $# -gt 0 ]; do
  case "$1" in
    --allow-file)
      [ $# -ge 2 ] || die_arg "--allow-file requires a path argument"
      ALLOW_FILE="$2"
      shift 2
      ;;
    --user)
      [ $# -ge 2 ] || die_arg "--user requires a user name"
      TARGET_USER="$2"
      shift 2
      ;;
    --dry-run)
      [ -z "$MODE" ] || die_arg "Cannot specify multiple mode flags (--dry-run, --apply, --remove)"
      MODE="dry-run"
      shift
      ;;
    --apply)
      [ -z "$MODE" ] || die_arg "Cannot specify multiple mode flags (--dry-run, --apply, --remove)"
      MODE="apply"
      shift
      ;;
    --remove)
      [ -z "$MODE" ] || die_arg "Cannot specify multiple mode flags (--dry-run, --apply, --remove)"
      MODE="remove"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      die_arg "Unknown argument: $1"
      ;;
  esac
done

[ -n "$MODE" ] || die_arg "Exactly one of --dry-run, --apply, or --remove must be specified"

if ! [[ "$TARGET_USER" =~ ^[a-z_][a-z0-9_-]{0,31}$ ]]; then
  die_arg "Invalid user name: $TARGET_USER"
fi

parsed_rules=()
if [ "$MODE" != "remove" ]; then
  [ -n "$ALLOW_FILE" ] || die_arg "--allow-file is required for --$MODE"
  if [ ! -f "$ALLOW_FILE" ] || [ ! -r "$ALLOW_FILE" ]; then
    die_arg "Allow file not found or not readable: $ALLOW_FILE"
  fi

  line_no=0
  while IFS= read -r raw_line || [ -n "$raw_line" ]; do
    line_no=$((line_no + 1))
    raw_line="${raw_line%$'\r'}"
    # Strip comment starting with #
    clean_line="${raw_line%%#*}"
    # Trim leading/trailing whitespace
    clean_line="${clean_line#"${clean_line%%[![:space:]]*}"}"
    clean_line="${clean_line%"${clean_line##*[![:space:]]}"}"

    if [ -z "$clean_line" ]; then
      continue
    fi

    read -r -a fields <<< "$clean_line"
    if [ "${#fields[@]}" -ne 3 ]; then
      die_arg "Invalid format at line $line_no in $ALLOW_FILE: expected '<IPv4 or CIDR> <tcp|udp> <port>', got '$clean_line'"
    fi

    target="${fields[0]}"
    proto_raw="${fields[1]}"
    port="${fields[2]}"

    if [[ "$target" == *:* ]]; then
      die_arg "IPv6 addresses are not supported in allowlist at line $line_no in $ALLOW_FILE: '$target'"
    fi

    if ! validate_cidr_or_ip "$target"; then
      die_arg "Invalid IPv4 address or CIDR at line $line_no in $ALLOW_FILE: '$target'"
    fi

    if [[ "$target" == *"/"* ]]; then
      ip_part="${target%%/*}"
      prefix="${target##*/}"
      if [ "$prefix" -lt 8 ]; then
        die_arg "CIDR prefix shorter than /8 is forbidden at line $line_no in $ALLOW_FILE: '$target'"
      fi
      if [ "$ip_part" = "0.0.0.0" ]; then
        die_arg "Destination 0.0.0.0 is forbidden at line $line_no in $ALLOW_FILE: '$target'"
      fi
    elif [ "$target" = "0.0.0.0" ]; then
      die_arg "Destination 0.0.0.0 is forbidden at line $line_no in $ALLOW_FILE: '$target'"
    fi

    proto="$(validate_proto "$proto_raw")" || die_arg "Invalid protocol at line $line_no in $ALLOW_FILE: '$proto_raw' (must be tcp or udp)"
    if ! validate_port "$port"; then
      die_arg "Invalid port at line $line_no in $ALLOW_FILE: '$port' (must be 1-65535)"
    fi

    parsed_rules+=("$target $proto $port")
  done < "$ALLOW_FILE"
fi

if [ "$MODE" = "apply" ] || [ "$MODE" = "remove" ]; then
  if [ "$(id -u)" -ne 0 ]; then
    die_runtime "--$MODE requires root privileges"
  fi
  for tool in iptables ip6tables; do
    command -v "$tool" >/dev/null 2>&1 || die_runtime "Required command not found: $tool"
  done
fi

TARGET_UID="$(id -u "$TARGET_USER" 2>/dev/null)" || die_arg "User does not exist: $TARGET_USER"
if ! [[ "$TARGET_UID" =~ ^[0-9]+$ ]]; then
  die_arg "Could not resolve numeric UID for user: $TARGET_USER"
fi

fw_exec() {
  local tool="$1"; shift
  if [ "$MODE" = "dry-run" ]; then
    printf '%s' "$tool"
    local a
    for a in "$@"; do
      if [[ "$a" == *[[:space:]]* ]] || [ -z "$a" ]; then
        printf ' "%s"' "$a"
      else
        printf ' %s' "$a"
      fi
    done
    printf '\n'
  else
    "$tool" "$@" || die_runtime "Command failed: $tool $*"
  fi
}

ensure_chain_and_hook() {
  local tool="$1"
  if [ "$MODE" = "dry-run" ]; then
    echo "$tool -N $CHAIN (if missing)"
    echo "$tool -F $CHAIN"
    echo "$tool -I OUTPUT 1 -m owner --uid-owner $TARGET_UID -j $CHAIN (if missing)"
    return
  fi
  "$tool" -N "$CHAIN" 2>/dev/null || true
  "$tool" -F "$CHAIN" || die_runtime "Failed to flush chain $CHAIN ($tool)"
  if ! "$tool" -C OUTPUT -m owner --uid-owner "$TARGET_UID" -j "$CHAIN" 2>/dev/null; then
    "$tool" -I OUTPUT 1 -m owner --uid-owner "$TARGET_UID" -j "$CHAIN" || die_runtime "Failed to hook OUTPUT -> $CHAIN ($tool)"
  fi
}

# One rule list for both --dry-run and --apply so the two cannot drift apart.
emit_v4_rules() {
  fw_exec iptables -A "$CHAIN" -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
  fw_exec iptables -A "$CHAIN" -o lo -j ACCEPT
  # Always drop link-local / cloud metadata (169.254.0.0/16 covers 169.254.169.254) even if listed in allow-file.
  fw_exec iptables -A "$CHAIN" -d 169.254.0.0/16 -j DROP

  local rule target proto port
  for rule in ${parsed_rules[@]+"${parsed_rules[@]}"}; do
    read -r target proto port <<< "$rule"
    fw_exec iptables -A "$CHAIN" -p "$proto" -d "$target" --dport "$port" -m conntrack --ctstate NEW -j ACCEPT
  done

  fw_exec iptables -A "$CHAIN" -m limit --limit 5/min --limit-burst 10 -j LOG --log-prefix "aidev-host-out: "
  # Use REJECT (not DROP) so the worker gets immediate ECONNREFUSED/EHOSTUNREACH instead of hanging until connect timeout.
  fw_exec iptables -A "$CHAIN" -j REJECT
}

emit_v6_rules() {
  fw_exec ip6tables -A "$CHAIN" -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
  fw_exec ip6tables -A "$CHAIN" -o lo -j ACCEPT
  # Use REJECT (not DROP) so blocked IPv6 egress fails fast without waiting for connect timeout.
  fw_exec ip6tables -A "$CHAIN" -j REJECT
}

remove_chain_and_hook() {
  local tool="$1"
  while "$tool" -C OUTPUT -m owner --uid-owner "$TARGET_UID" -j "$CHAIN" 2>/dev/null; do
    "$tool" -D OUTPUT -m owner --uid-owner "$TARGET_UID" -j "$CHAIN" || die_runtime "Failed to remove OUTPUT hook ($tool)"
  done
  if "$tool" -L "$CHAIN" -n >/dev/null 2>&1; then
    "$tool" -F "$CHAIN" || die_runtime "Failed to flush chain $CHAIN ($tool)"
    "$tool" -X "$CHAIN" || die_runtime "Failed to delete chain $CHAIN ($tool)"
  fi
}

if [ "$MODE" = "remove" ]; then
  remove_chain_and_hook iptables
  remove_chain_and_hook ip6tables
  exit 0
fi

ensure_chain_and_hook iptables
emit_v4_rules
ensure_chain_and_hook ip6tables
emit_v6_rules
