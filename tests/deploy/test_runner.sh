#!/usr/bin/env bash
# Tests for runner isolation configuration, Dockerfile, compose file, and firewall script.
# No docker daemon or root privileges required.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
COMPOSE_FILE="$ROOT/deploy/compose.runner.yaml"
DOCKERFILE="$ROOT/deploy/runner/Dockerfile"
FIREWALL_SCRIPT="$ROOT/deploy/runner-firewall.sh"
ALLOW_EXAMPLE="$ROOT/deploy/runner-egress.allow.example"

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT

pass=0; fail=0

expect_pass() {
  local name="$1"; shift
  local out code
  out="$("$@" 2>&1)"; code=$?
  if [ "$code" -eq 0 ]; then
    echo "PASS  $name"; pass=$((pass + 1))
  else
    echo "FAIL  $name (exit=$code, output: $out)"; fail=$((fail + 1))
  fi
}

expect_fail() {
  local name="$1"; shift
  local out code
  out="$("$@" 2>&1)"; code=$?
  if [ "$code" -ne 0 ]; then
    echo "PASS  $name"; pass=$((pass + 1))
  else
    echo "FAIL  $name (expected non-zero exit, got 0, output: $out)"; fail=$((fail + 1))
  fi
}

# ==========================================
# 1. Compose file static checks
# ==========================================

# 1.1 Files exist
if [ -f "$COMPOSE_FILE" ]; then
  echo "PASS  compose file exists"; pass=$((pass + 1))
else
  echo "FAIL  compose file missing: $COMPOSE_FILE"; fail=$((fail + 1))
fi

# 1.2 Required hardening attributes
if grep -qE '^\s*runtime:\s*runsc' "$COMPOSE_FILE"; then
  echo "PASS  compose has runtime: runsc"; pass=$((pass + 1))
else
  echo "FAIL  compose missing runtime: runsc"; fail=$((fail + 1))
fi

if grep -qE '^\s*read_only:\s*true' "$COMPOSE_FILE"; then
  echo "PASS  compose has read_only: true"; pass=$((pass + 1))
else
  echo "FAIL  compose missing read_only: true"; fail=$((fail + 1))
fi

if grep -qE '^\s*user:\s*["'\'']?10001:10001["'\'']?' "$COMPOSE_FILE"; then
  echo "PASS  compose has user 10001:10001"; pass=$((pass + 1))
else
  echo "FAIL  compose missing user 10001:10001"; fail=$((fail + 1))
fi

if grep -A 2 -E '^\s*cap_drop:' "$COMPOSE_FILE" | grep -qE 'ALL'; then
  echo "PASS  compose has cap_drop ALL"; pass=$((pass + 1))
else
  echo "FAIL  compose missing cap_drop ALL"; fail=$((fail + 1))
fi

if grep -qE 'no-new-privileges:\s*true' "$COMPOSE_FILE"; then
  echo "PASS  compose has no-new-privileges:true"; pass=$((pass + 1))
else
  echo "FAIL  compose missing no-new-privileges:true"; fail=$((fail + 1))
fi

# 1.3 Forbidden elements absent
if grep -qF "docker.sock" "$COMPOSE_FILE"; then
  echo "FAIL  compose must not reference docker.sock"; fail=$((fail + 1))
else
  echo "PASS  compose forbids docker.sock"; pass=$((pass + 1))
fi

if grep -qE '^\s*privileged:\s*true' "$COMPOSE_FILE"; then
  echo "FAIL  compose must not set privileged: true"; fail=$((fail + 1))
else
  echo "PASS  compose forbids privileged: true"; pass=$((pass + 1))
fi

if grep -qE '^\s*network_mode:\s*host' "$COMPOSE_FILE"; then
  echo "FAIL  compose must not set network_mode: host"; fail=$((fail + 1))
else
  echo "PASS  compose forbids network_mode: host"; pass=$((pass + 1))
fi

if grep -qE '^\s*env_file:' "$COMPOSE_FILE"; then
  echo "FAIL  compose must not use env_file"; fail=$((fail + 1))
else
  echo "PASS  compose forbids env_file"; pass=$((pass + 1))
fi

if grep -qF "/etc/aidevteam" "$COMPOSE_FILE"; then
  echo "FAIL  compose must not reference /etc/aidevteam"; fail=$((fail + 1))
else
  echo "PASS  compose forbids /etc/aidevteam"; pass=$((pass + 1))
fi

# 1.4 Subnet isolation (differs from 250 production and 251 staging)
if grep -qF "172.30.250." "$COMPOSE_FILE" || grep -qF "172.30.251." "$COMPOSE_FILE"; then
  echo "FAIL  compose subnet must not overlap with production (250) or staging (251)"; fail=$((fail + 1))
else
  echo "PASS  compose subnet differs from prod and staging"; pass=$((pass + 1))
fi

# ==========================================
# 2. Dockerfile static checks
# ==========================================

if [ -f "$DOCKERFILE" ]; then
  echo "PASS  runner Dockerfile exists"; pass=$((pass + 1))
else
  echo "FAIL  runner Dockerfile missing: $DOCKERFILE"; fail=$((fail + 1))
fi

# 2.1 USER 10001 is the last USER instruction
last_user="$(grep -E '^\s*USER\s+' "$DOCKERFILE" | tail -n 1)"
if grep -qE '10001' <<< "$last_user"; then
  echo "PASS  Dockerfile has USER 10001 as last USER directive"; pass=$((pass + 1))
else
  echo "FAIL  Dockerfile last USER directive must be 10001 (got: $last_user)"; fail=$((fail + 1))
fi

# 2.2 Forbidden tools absent from instructions
non_comment_dockerfile="$(grep -v -E '^\s*#' "$DOCKERFILE")"
if grep -qE '\b(curl|wget|sudo|docker)\b' <<< "$non_comment_dockerfile"; then
  echo "FAIL  Dockerfile contains forbidden tools (curl, wget, sudo, docker)"; fail=$((fail + 1))
else
  echo "PASS  Dockerfile contains no curl, wget, sudo, docker"; pass=$((pass + 1))
fi

# ==========================================
# 3. Firewall script dry-run checks
# ==========================================

if [ -f "$FIREWALL_SCRIPT" ]; then
  echo "PASS  firewall script exists"; pass=$((pass + 1))
else
  echo "FAIL  firewall script missing: $FIREWALL_SCRIPT"; fail=$((fail + 1))
fi

# 3.1 Argument validation
expect_fail "firewall rejects missing mode flag" \
  bash "$FIREWALL_SCRIPT" --allow-file "$ALLOW_EXAMPLE" --subnet 172.30.252.0/24

expect_fail "firewall rejects both dry-run and apply" \
  bash "$FIREWALL_SCRIPT" --allow-file "$ALLOW_EXAMPLE" --subnet 172.30.252.0/24 --dry-run --apply

expect_fail "firewall rejects missing subnet" \
  bash "$FIREWALL_SCRIPT" --allow-file "$ALLOW_EXAMPLE" --dry-run

expect_fail "firewall rejects invalid subnet CIDR" \
  bash "$FIREWALL_SCRIPT" --allow-file "$ALLOW_EXAMPLE" --subnet 172.30.252.0/33 --dry-run

expect_fail "firewall rejects missing allow-file" \
  bash "$FIREWALL_SCRIPT" --subnet 172.30.252.0/24 --dry-run

expect_fail "firewall rejects non-existent allow-file" \
  bash "$FIREWALL_SCRIPT" --allow-file "$TMP/non_existent.allow" --subnet 172.30.252.0/24 --dry-run

# 3.2 Fixture allowlist checks
FIXTURE="$TMP/test.allow"
cat << 'EOF' > "$FIXTURE"
# Allowlist fixture
203.0.113.10 tcp 443
198.51.100.53 udp 53
EOF

dry_out="$(bash "$FIREWALL_SCRIPT" --allow-file "$FIXTURE" --subnet 172.30.252.0/24 --dry-run 2>&1)"
dry_code=$?

if [ "$dry_code" -eq 0 ]; then
  echo "PASS  firewall dry-run succeeds on valid fixture"; pass=$((pass + 1))
else
  echo "FAIL  firewall dry-run failed on valid fixture (exit=$dry_code)"; fail=$((fail + 1))
fi

# 3.3 Block rules (metadata, RFC1918, loopback) stand BEFORE allow rules
last_block_line=$(echo "$dry_out" | grep -n -E '\-d (169\.254\.169\.254|10\.0\.0\.0/8|172\.16\.0\.0/12|192\.168\.0\.0/16|127\.0\.0\.0/8) -j DROP' | tail -n 1 | cut -d: -f1)
first_allow_line=$(echo "$dry_out" | grep -n -E '\-p (tcp|udp) -d .* --dport .* -j ACCEPT' | head -n 1 | cut -d: -f1)

if [ -n "$last_block_line" ] && [ -n "$first_allow_line" ] && [ "$last_block_line" -lt "$first_allow_line" ]; then
  echo "PASS  metadata, RFC1918, and loopback block rules stand before allow rules"; pass=$((pass + 1))
else
  echo "FAIL  block rules must precede allow rules (last_block=$last_block_line, first_allow=$first_allow_line)"; fail=$((fail + 1))
fi

# 3.4 Each allowlist line generates exactly one allow rule
allow_rule_count=$(echo "$dry_out" | grep -c -E '\-p (tcp|udp) -d .* --dport .* -j ACCEPT')
if [ "$allow_rule_count" -eq 2 ]; then
  echo "PASS  each allowlist line generates exactly one allow rule (count=2)"; pass=$((pass + 1))
else
  echo "FAIL  expected 2 allow rules, got $allow_rule_count"; fail=$((fail + 1))
fi

# 3.5 Last rule of the forward chain is DROP
last_rule=$(echo "$dry_out" | grep -E '^iptables -A AIDEV-RUNNER ' | tail -n 1)
if [ "$last_rule" = "iptables -A AIDEV-RUNNER -j DROP" ]; then
  echo "PASS  last rule of AIDEV-RUNNER is DROP"; pass=$((pass + 1))
else
  echo "FAIL  last rule of AIDEV-RUNNER is not DROP (got: $last_rule)"; fail=$((fail + 1))
fi

# 3.5b Runner -> host traffic goes through INPUT, not DOCKER-USER: it needs its own hook and chain,
# and that chain must allow nothing new (only replies), even when the allowlist is non-empty.
if echo "$dry_out" | grep -q -F "iptables -I INPUT 1 -s 172.30.252.0/24 -j AIDEV-RUNNER-IN"; then
  echo "PASS  INPUT hook for runner subnet present"; pass=$((pass + 1))
else
  echo "FAIL  INPUT hook for runner subnet missing"; fail=$((fail + 1))
fi
in_rules=$(echo "$dry_out" | grep -E '^iptables -A AIDEV-RUNNER-IN ')
in_expected="iptables -A AIDEV-RUNNER-IN -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
iptables -A AIDEV-RUNNER-IN -m limit --limit 5/min --limit-burst 10 -j LOG --log-prefix AIDEV-RUNNER-IN-DROP:
iptables -A AIDEV-RUNNER-IN -j DROP"
if [ "$in_rules" = "$in_expected" ]; then
  echo "PASS  AIDEV-RUNNER-IN only accepts replies, then drops"; pass=$((pass + 1))
else
  echo "FAIL  AIDEV-RUNNER-IN rules unexpected: $in_rules"; fail=$((fail + 1))
fi

# 3.5c Extra reserved ranges are blocked before any allow rule (CGNAT, link-local, multicast, reserved)
for range in 100.64.0.0/10 169.254.0.0/16 224.0.0.0/4 240.0.0.0/4 0.0.0.0/8; do
  bl=$(echo "$dry_out" | grep -n -F "iptables -A AIDEV-RUNNER -d $range -j DROP" | cut -d: -f1)
  if [ -n "$bl" ] && [ "$bl" -lt "$first_allow_line" ]; then
    echo "PASS  $range blocked before allow rules"; pass=$((pass + 1))
  else
    echo "FAIL  $range not blocked before allow rules"; fail=$((fail + 1))
  fi
done

# 3.6 Allowlist with LAN IP still blocked by preceding LAN block rule
LAN_FIXTURE="$TMP/lan.allow"
cat << 'EOF' > "$LAN_FIXTURE"
192.168.250.30 tcp 5432
EOF

lan_out="$(bash "$FIREWALL_SCRIPT" --allow-file "$LAN_FIXTURE" --subnet 172.30.252.0/24 --dry-run 2>&1)"
lan_block_line=$(echo "$lan_out" | grep -n -F "iptables -A AIDEV-RUNNER -d 192.168.0.0/16 -j DROP" | cut -d: -f1)
lan_allow_line=$(echo "$lan_out" | grep -n -F "iptables -A AIDEV-RUNNER -p tcp -d 192.168.250.30 --dport 5432 -j ACCEPT" | cut -d: -f1)

if [ -n "$lan_block_line" ] && [ -n "$lan_allow_line" ] && [ "$lan_block_line" -lt "$lan_allow_line" ]; then
  echo "PASS  allowlist LAN entry is preceded by LAN drop rule"; pass=$((pass + 1))
else
  echo "FAIL  LAN drop rule must precede LAN allow entry"; fail=$((fail + 1))
fi

# 3.7 Invalid line formats exit != 0 and print no allow rules
test_invalid_allow_line() {
  local desc="$1" line="$2"
  local bad_file="$TMP/bad.allow"
  echo "$line" > "$bad_file"
  local out code
  out="$(bash "$FIREWALL_SCRIPT" --allow-file "$bad_file" --subnet 172.30.252.0/24 --dry-run 2>&1)"; code=$?
  if [ "$code" -ne 0 ] && ! grep -qF -- "-j ACCEPT" <<< "$out"; then
    echo "PASS  rejects invalid allowlist $desc"; pass=$((pass + 1))
  else
    echo "FAIL  failed to reject invalid allowlist $desc (exit=$code, allow_rules_found)"; fail=$((fail + 1))
  fi
}

test_invalid_allow_line "domain name instead of IP" "example.com tcp 443"
test_invalid_allow_line "port 0" "203.0.113.10 tcp 0"
test_invalid_allow_line "port > 65535" "203.0.113.10 tcp 65536"
test_invalid_allow_line "non-numeric port" "203.0.113.10 tcp https"
test_invalid_allow_line "unsupported protocol" "203.0.113.10 icmp 8"
test_invalid_allow_line "invalid CIDR mask" "203.0.113.0/33 tcp 443"
test_invalid_allow_line "invalid IPv4 octet" "256.0.0.1 tcp 80"
test_invalid_allow_line "missing port field" "203.0.113.10 tcp"
test_invalid_allow_line "extra unexpected field" "203.0.113.10 tcp 443 extra"

# 3.8 Empty allowlist succeeds and produces only block and DROP rules
EMPTY_FIXTURE="$TMP/empty.allow"
cat << 'EOF' > "$EMPTY_FIXTURE"
# Only comments
   
# and empty lines
EOF

empty_out="$(bash "$FIREWALL_SCRIPT" --allow-file "$EMPTY_FIXTURE" --subnet 172.30.252.0/24 --dry-run 2>&1)"
empty_code=$?
empty_accept_count=$(echo "$empty_out" | grep -c -E '\-j ACCEPT' || true)

# Exactly 1 ACCEPT rule (for ESTABLISHED,RELATED conntrack), 0 custom egress allow rules
custom_accept_count=$(echo "$empty_out" | grep -c -E '\-p (tcp|udp) -d .* --dport .* -j ACCEPT' || true)
if [ "$empty_code" -eq 0 ] && [ "$custom_accept_count" -eq 0 ] && grep -qF -- "iptables -A AIDEV-RUNNER -j DROP" <<< "$empty_out"; then
  echo "PASS  empty allowlist outputs only block and DROP rules"; pass=$((pass + 1))
else
  echo "FAIL  empty allowlist check failed (exit=$empty_code, custom_accept=$custom_accept_count)"; fail=$((fail + 1))
fi

# 3.9 Dry-run idempotency / deterministic output
out1="$(bash "$FIREWALL_SCRIPT" --allow-file "$ALLOW_EXAMPLE" --subnet 172.30.252.0/24 --dry-run)"
out2="$(bash "$FIREWALL_SCRIPT" --allow-file "$ALLOW_EXAMPLE" --subnet 172.30.252.0/24 --dry-run)"
if [ "$out1" = "$out2" ]; then
  echo "PASS  dry-run executed twice produces identical output"; pass=$((pass + 1))
else
  echo "FAIL  dry-run output is not deterministic"; fail=$((fail + 1))
fi

echo "---"
echo "passed=$pass failed=$fail"
[ "$fail" -eq 0 ]
