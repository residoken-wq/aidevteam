#!/usr/bin/env bash
# Configures host-level egress firewall for isolated runner container subnet (Plan A).
# Dedicated iptables chain: AIDEV-RUNNER, hooked from DOCKER-USER.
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

if [ "$MODE" = "dry-run" ]; then
  echo "iptables -N AIDEV-RUNNER 2>/dev/null || true"
  echo "iptables -F AIDEV-RUNNER"
  echo "iptables -C DOCKER-USER -s $SUBNET -j AIDEV-RUNNER 2>/dev/null || iptables -I DOCKER-USER -s $SUBNET -j AIDEV-RUNNER"
  echo "iptables -A AIDEV-RUNNER -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT"
  echo "iptables -A AIDEV-RUNNER -d 169.254.169.254 -j DROP"
  echo "iptables -A AIDEV-RUNNER -d 10.0.0.0/8 -j DROP"
  echo "iptables -A AIDEV-RUNNER -d 172.16.0.0/12 -j DROP"
  echo "iptables -A AIDEV-RUNNER -d 192.168.0.0/16 -j DROP"
  echo "iptables -A AIDEV-RUNNER -d 127.0.0.0/8 -j DROP"
  for rule in ${parsed_rules[@]+"${parsed_rules[@]}"}; do
    read -r target proto port <<< "$rule"
    echo "iptables -A AIDEV-RUNNER -p $proto -d $target --dport $port -j ACCEPT"
  done
  echo "iptables -A AIDEV-RUNNER -m limit --limit 5/min --limit-burst 10 -j LOG --log-prefix \"AIDEV-RUNNER-DROP: \""
  echo "iptables -A AIDEV-RUNNER -j DROP"
elif [ "$MODE" = "apply" ]; then
  if [ "$(id -u)" -ne 0 ]; then
    echo "ERROR: --apply requires root privileges" >&2
    exit 1
  fi
  iptables -N AIDEV-RUNNER 2>/dev/null || true
  iptables -F AIDEV-RUNNER
  if ! iptables -C DOCKER-USER -s "$SUBNET" -j AIDEV-RUNNER 2>/dev/null; then
    iptables -I DOCKER-USER -s "$SUBNET" -j AIDEV-RUNNER
  fi
  iptables -A AIDEV-RUNNER -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
  iptables -A AIDEV-RUNNER -d 169.254.169.254 -j DROP
  iptables -A AIDEV-RUNNER -d 10.0.0.0/8 -j DROP
  iptables -A AIDEV-RUNNER -d 172.16.0.0/12 -j DROP
  iptables -A AIDEV-RUNNER -d 192.168.0.0/16 -j DROP
  iptables -A AIDEV-RUNNER -d 127.0.0.0/8 -j DROP
  for rule in ${parsed_rules[@]+"${parsed_rules[@]}"}; do
    read -r target proto port <<< "$rule"
    iptables -A AIDEV-RUNNER -p "$proto" -d "$target" --dport "$port" -j ACCEPT
  done
  iptables -A AIDEV-RUNNER -m limit --limit 5/min --limit-burst 10 -j LOG --log-prefix "AIDEV-RUNNER-DROP: "
  iptables -A AIDEV-RUNNER -j DROP
fi
