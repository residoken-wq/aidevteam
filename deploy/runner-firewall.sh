#!/usr/bin/env bash
# Host-level egress firewall for the isolated runner subnet (Plan A, D-2026-11-30-11/-16:
# rootful Docker + userns-remap + gVisor). Chains AIDEV-RUNNER (from DOCKER-USER) and AIDEV-RUNNER-IN (from INPUT).
#
# Usage:
#   runner-firewall.sh --allow-file <path> --subnet <cidr> (--dry-run | --apply)

set -euo pipefail

ALLOW_FILE=""
SUBNET=""
MODE=""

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

validate_subnet() {
  local subnet="$1"
  if [[ "$subnet" != *"/"* ]]; then
    return 1
  fi
  validate_cidr_or_ip "$subnet"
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
      [ $# -gt 1 ] || { echo "ERROR: --allow-file requires a path argument" >&2; exit 1; }
      ALLOW_FILE="$2"
      shift 2
      ;;
    --subnet)
      [ $# -gt 1 ] || { echo "ERROR: --subnet requires a CIDR argument" >&2; exit 1; }
      SUBNET="$2"
      shift 2
      ;;
    --dry-run)
      if [ -n "$MODE" ]; then
        echo "ERROR: Cannot specify both --dry-run and --apply" >&2
        exit 1
      fi
      MODE="dry-run"
      shift
      ;;
    --apply)
      if [ -n "$MODE" ]; then
        echo "ERROR: Cannot specify both --dry-run and --apply" >&2
        exit 1
      fi
      MODE="apply"
      shift
      ;;
    *)
      echo "ERROR: Unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

if [ -z "$ALLOW_FILE" ]; then
  echo "ERROR: --allow-file is required" >&2
  exit 1
fi

if [ -z "$SUBNET" ]; then
  echo "ERROR: --subnet is required" >&2
  exit 1
fi

if [ -z "$MODE" ]; then
  echo "ERROR: Exactly one of --dry-run or --apply must be specified" >&2
  exit 1
fi

if [ ! -f "$ALLOW_FILE" ]; then
  echo "ERROR: Allow file not found or not readable: $ALLOW_FILE" >&2
  exit 1
fi

if ! validate_subnet "$SUBNET"; then
  echo "ERROR: Invalid subnet CIDR: $SUBNET" >&2
  exit 1
fi

parsed_rules=()
line_no=0

while IFS= read -r raw_line || [ -n "$raw_line" ]; do
  line_no=$((line_no + 1))
  # Strip comment starting with #
  clean_line="${raw_line%%#*}"
  # Trim whitespace
  clean_line="${clean_line#"${clean_line%%[![:space:]]*}"}"
  clean_line="${clean_line%"${clean_line##*[![:space:]]}"}"

  if [ -z "$clean_line" ]; then
    continue
  fi

  # Split into fields
  read -r -a fields <<< "$clean_line"
  if [ "${#fields[@]}" -ne 3 ]; then
    echo "ERROR: Invalid format at line $line_no in $ALLOW_FILE: expected '<IPv4 or CIDR> <tcp|udp> <port>', got '$clean_line'" >&2
    exit 1
  fi

  target="${fields[0]}"
  proto_raw="${fields[1]}"
  port="${fields[2]}"

  if ! validate_cidr_or_ip "$target"; then
    echo "ERROR: Invalid IPv4 address or CIDR at line $line_no in $ALLOW_FILE: '$target'" >&2
    exit 1
  fi

  proto="$(validate_proto "$proto_raw")" || {
    echo "ERROR: Invalid protocol at line $line_no in $ALLOW_FILE: '$proto_raw' (must be tcp or udp)" >&2
    exit 1
  }

  if ! validate_port "$port"; then
    echo "ERROR: Invalid port at line $line_no in $ALLOW_FILE: '$port' (must be 1-65535)" >&2
    exit 1
  fi

  parsed_rules+=("$target $proto $port")
done < "$ALLOW_FILE"

# ---------------------------------------------------------------------------------------------
# One rule list, used by both --dry-run (printed) and --apply (executed), so the two can never
# drift apart. Each entry is the argument list of one iptables call.
#
# Two hooks are needed (rootful Docker + userns-remap, D-2026-11-30-16):
#   - FORWARD/DOCKER-USER: runner -> anything routed through the host (internet, LAN, other containers).
#   - INPUT: runner -> the host itself (gateway address, host LAN IP, published ports). These packets
#     are addressed to the host and never traverse DOCKER-USER, so without this hook the runner could
#     reach every service listening on the host.
# ---------------------------------------------------------------------------------------------
FWD_CHAIN="AIDEV-RUNNER"
IN_CHAIN="AIDEV-RUNNER-IN"

# Destinations blocked before any allow rule, even if the allowlist names them: cloud metadata,
# "this network", RFC1918 (LAN, Docker networks incl. production/staging), CGNAT, loopback,
# link-local, multicast and reserved space.
BLOCKED_DESTS=(
  169.254.169.254/32
  0.0.0.0/8
  10.0.0.0/8
  100.64.0.0/10
  127.0.0.0/8
  169.254.0.0/16
  172.16.0.0/12
  192.168.0.0/16
  224.0.0.0/4
  240.0.0.0/4
)

RULES=()
add_rule() { RULES+=("$*"); }

# Forward chain (egress through the host).
add_rule "-A $FWD_CHAIN -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT"
for dest in "${BLOCKED_DESTS[@]}"; do
  add_rule "-A $FWD_CHAIN -d $dest -j DROP"
done
for rule in ${parsed_rules[@]+"${parsed_rules[@]}"}; do
  read -r target proto port <<< "$rule"
  add_rule "-A $FWD_CHAIN -p $proto -d $target --dport $port -j ACCEPT"
done
add_rule "-A $FWD_CHAIN -m limit --limit 5/min --limit-burst 10 -j LOG --log-prefix AIDEV-RUNNER-DROP:"
add_rule "-A $FWD_CHAIN -j DROP"

# Input chain (runner -> host). Nothing on the host is reachable from the runner.
add_rule "-A $IN_CHAIN -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT"
add_rule "-A $IN_CHAIN -m limit --limit 5/min --limit-burst 10 -j LOG --log-prefix AIDEV-RUNNER-IN-DROP:"
add_rule "-A $IN_CHAIN -j DROP"

run_ipt() {
  # $1: "dry-run" | "apply"; remaining words: iptables arguments (no shell evaluation).
  local mode="$1"; shift
  if [ "$mode" = "dry-run" ]; then
    echo "iptables $*"
  else
    iptables "$@"
  fi
}

ensure_chain_and_hook() {
  # $1 mode, $2 chain, $3 parent chain
  local mode="$1" chain="$2" parent="$3"
  if [ "$mode" = "dry-run" ]; then
    echo "iptables -N $chain (if missing)"
    echo "iptables -F $chain"
    echo "iptables -I $parent 1 -s $SUBNET -j $chain (if missing)"
    return
  fi
  iptables -N "$chain" 2>/dev/null || true
  iptables -F "$chain"
  if ! iptables -C "$parent" -s "$SUBNET" -j "$chain" 2>/dev/null; then
    iptables -I "$parent" 1 -s "$SUBNET" -j "$chain"
  fi
}

if [ "$MODE" = "apply" ] && [ "$(id -u)" -ne 0 ]; then
  echo "ERROR: --apply requires root privileges" >&2
  exit 1
fi

ensure_chain_and_hook "$MODE" "$FWD_CHAIN" DOCKER-USER
ensure_chain_and_hook "$MODE" "$IN_CHAIN" INPUT
for r in "${RULES[@]}"; do
  # Rules contain only validated tokens (IPs, CIDRs, ports, tcp/udp, fixed words): safe to split.
  # shellcheck disable=SC2086
  run_ipt "$MODE" $r
done
