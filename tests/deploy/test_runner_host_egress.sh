#!/usr/bin/env bash
# Tests for deploy/runner/host-egress-firewall.sh and deploy/runner/host-egress.allow.example (D6-9).
# Uses fake iptables, ip6tables, and id on PATH; requires no root or real kernel netfilter.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SCRIPT="$ROOT/deploy/runner/host-egress-firewall.sh"
ALLOW_EXAMPLE="$ROOT/deploy/runner/host-egress.allow.example"

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
BIN="$TMP/bin"
STATE="$TMP/state"
mkdir -p "$BIN" "$STATE"
export FW_LOG="$TMP/fw.log"
export FW_STATE="$STATE"

# ---------- fakes ----------
cat > "$BIN/id" <<'EOF'
#!/usr/bin/env bash
if [ $# -eq 1 ] && [ "$1" = "-u" ]; then
  echo "${FAKE_EUID:-0}"
  exit 0
fi
if [ $# -eq 2 ] && [ "$1" = "-u" ]; then
  if [ "${FAKE_USER_MISSING:-0}" = "1" ] || [ "$2" = "missinguser" ]; then
    exit 1
  fi
  echo "${FAKE_TARGET_UID:-998}"
  exit 0
fi
exit 1
EOF

make_fake_ipt() {
  local tool="$1" prefix="$2"
  cat > "$BIN/$tool" <<EOF
#!/usr/bin/env bash
line="$tool"
for a in "\$@"; do
  if [[ "\$a" == *[[:space:]]* ]] || [ -z "\$a" ]; then
    line="\$line \"\$a\""
  else
    line="\$line \$a"
  fi
done
echo "\$line" >> "\$FW_LOG"

chain_file="\$FW_STATE/${prefix}_chain"
hook_file="\$FW_STATE/${prefix}_hooks"

case "\$1" in
  -N)
    [ -e "\$chain_file" ] && exit 1
    : > "\$chain_file"
    exit 0
    ;;
  -F)
    [ -e "\$chain_file" ] || exit 1
    : > "\$chain_file"
    exit 0
    ;;
  -X)
    [ -e "\$chain_file" ] || exit 1
    rm -f "\$chain_file"
    exit 0
    ;;
  -L)
    [ -e "\$chain_file" ] && exit 0
    exit 1
    ;;
  -C)
    count="\$(cat "\$hook_file" 2>/dev/null || echo 0)"
    [ "\$count" -gt 0 ] && exit 0
    exit 1
    ;;
  -I)
    count="\$(cat "\$hook_file" 2>/dev/null || echo 0)"
    echo "\$((count + 1))" > "\$hook_file"
    exit 0
    ;;
  -D)
    count="\$(cat "\$hook_file" 2>/dev/null || echo 0)"
    [ "\$count" -gt 0 ] || exit 1
    echo "\$((count - 1))" > "\$hook_file"
    exit 0
    ;;
  -A)
    echo "\$line" >> "\$chain_file"
    exit 0
    ;;
esac
exit 1
EOF
  chmod +x "$BIN/$tool"
}

make_fake_ipt iptables v4
make_fake_ipt ip6tables v6
chmod +x "$BIN/id"
export PATH="$BIN:$PATH"

reset_fw() {
  rm -rf "$STATE"/*
  : > "$FW_LOG"
}

pass=0; fail=0
ok()  { echo "PASS  $1"; pass=$((pass + 1)); }
bad() { echo "FAIL  $1"; [ $# -gt 1 ] && echo "$2" | sed 's/^/      /'; fail=$((fail + 1)); }

# ---------- 1. Dry-run rule order & example allowlist ----------
reset_fw
example_out="$(bash "$SCRIPT" --allow-file "$ALLOW_EXAMPLE" --dry-run 2>&1)"
example_rc=$?
if [ "$example_rc" -eq 0 ] && [ ! -s "$FW_LOG" ]; then
  ok "dry-run succeeds on host-egress.allow.example without invoking iptables"
else
  bad "dry-run on host-egress.allow.example (exit=$example_rc)" "$example_out"
fi

FIXTURE="$TMP/valid.allow"
cat > "$FIXTURE" <<'EOF'
# Control Center (private IP allowed when explicitly listed)
10.20.0.5 tcp 443
# GitHub git range
192.0.2.0/24 tcp 443
# DNS
198.51.100.53 udp 53
EOF

reset_fw
dry_out="$(bash "$SCRIPT" --allow-file "$FIXTURE" --dry-run 2>&1)"
dry_rc=$?
if [ "$dry_rc" -eq 0 ]; then ok "dry-run succeeds on valid fixture"; else bad "dry-run on valid fixture (exit=$dry_rc)" "$dry_out"; fi

v4_dry="$(printf '%s\n' "$dry_out" | grep -E '^iptables -A AIDEV-RUNNER-HOST-OUT ')"
expected_v4="iptables -A AIDEV-RUNNER-HOST-OUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
iptables -A AIDEV-RUNNER-HOST-OUT -o lo -j ACCEPT
iptables -A AIDEV-RUNNER-HOST-OUT -d 169.254.0.0/16 -j DROP
iptables -A AIDEV-RUNNER-HOST-OUT -p tcp -d 10.20.0.5 --dport 443 -m conntrack --ctstate NEW -j ACCEPT
iptables -A AIDEV-RUNNER-HOST-OUT -p tcp -d 192.0.2.0/24 --dport 443 -m conntrack --ctstate NEW -j ACCEPT
iptables -A AIDEV-RUNNER-HOST-OUT -p udp -d 198.51.100.53 --dport 53 -m conntrack --ctstate NEW -j ACCEPT
iptables -A AIDEV-RUNNER-HOST-OUT -m limit --limit 5/min --limit-burst 10 -j LOG --log-prefix \"aidev-host-out: \"
iptables -A AIDEV-RUNNER-HOST-OUT -j REJECT"

if [ "$v4_dry" = "$expected_v4" ]; then
  ok "dry-run IPv4 rules follow exact order: established -> lo -> drop link-local -> allowlist -> log -> reject"
else
  bad "dry-run IPv4 rules mismatch" "$v4_dry"
fi

v6_dry="$(printf '%s\n' "$dry_out" | grep -E '^ip6tables -A AIDEV-RUNNER-HOST-OUT ')"
expected_v6="ip6tables -A AIDEV-RUNNER-HOST-OUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
ip6tables -A AIDEV-RUNNER-HOST-OUT -o lo -j ACCEPT
ip6tables -A AIDEV-RUNNER-HOST-OUT -j REJECT"

if [ "$v6_dry" = "$expected_v6" ]; then
  ok "dry-run IPv6 rules follow exact order: established -> lo -> reject"
else
  bad "dry-run IPv6 rules mismatch" "$v6_dry"
fi

if grep -qF "iptables -I OUTPUT 1 -m owner --uid-owner 998 -j AIDEV-RUNNER-HOST-OUT" <<<"$dry_out" && \
   grep -qF "ip6tables -I OUTPUT 1 -m owner --uid-owner 998 -j AIDEV-RUNNER-HOST-OUT" <<<"$dry_out"; then
  ok "dry-run shows OUTPUT owner hook for v4 and v6"
else
  bad "dry-run missing OUTPUT owner hook" "$dry_out"
fi

# ---------- 2. Dry-run and apply produce the EXACT same rule list ----------
reset_fw
apply_out="$(bash "$SCRIPT" --allow-file "$FIXTURE" --apply 2>&1)"
apply_rc=$?
v4_apply="$(grep -E '^iptables -A AIDEV-RUNNER-HOST-OUT ' "$FW_LOG")"
v6_apply="$(grep -E '^ip6tables -A AIDEV-RUNNER-HOST-OUT ' "$FW_LOG")"

if [ "$apply_rc" -eq 0 ] && [ "$v4_dry" = "$v4_apply" ] && [ "$v6_dry" = "$v6_apply" ]; then
  ok "dry-run and apply generate the exact same v4 and v6 rule lists"
else
  bad "dry-run vs apply rule list mismatch (exit=$apply_rc)" "$(diff -u <(printf '%s\n%s\n' "$v4_dry" "$v6_dry") <(printf '%s\n%s\n' "$v4_apply" "$v6_apply") || true)"
fi

# ---------- 3. Applying twice is idempotent and does not duplicate OUTPUT hooks ----------
: > "$FW_LOG"
apply2_out="$(bash "$SCRIPT" --allow-file "$FIXTURE" --apply 2>&1)"
apply2_rc=$?
v4_hooks="$(cat "$STATE/v4_hooks" 2>/dev/null || echo 0)"
v6_hooks="$(cat "$STATE/v6_hooks" 2>/dev/null || echo 0)"
v4_inserts="$(grep -c '^iptables -I OUTPUT ' "$FW_LOG" || true)"
v6_inserts="$(grep -c '^ip6tables -I OUTPUT ' "$FW_LOG" || true)"

if [ "$apply2_rc" -eq 0 ] && [ "$v4_hooks" -eq 1 ] && [ "$v6_hooks" -eq 1 ] && [ "$v4_inserts" -eq 0 ] && [ "$v6_inserts" -eq 0 ]; then
  ok "applying twice does not duplicate OUTPUT hooks (v4=$v4_hooks, v6=$v6_hooks)"
else
  bad "second apply duplicated or failed hook check (rc=$apply2_rc v4_hooks=$v4_hooks v6_hooks=$v6_hooks v4_ins=$v4_inserts v6_ins=$v6_inserts)" "$(cat "$FW_LOG")"
fi

# ---------- 4. Remove cleans up hooks and chains (v4/v6) without touching other chains ----------
: > "$FW_LOG"
rm_out="$(bash "$SCRIPT" --remove 2>&1)"
rm_rc=$?
v4_hooks_after="$(cat "$STATE/v4_hooks" 2>/dev/null || echo 0)"
v6_hooks_after="$(cat "$STATE/v6_hooks" 2>/dev/null || echo 0)"

if [ "$rm_rc" -eq 0 ] && [ "$v4_hooks_after" -eq 0 ] && [ "$v6_hooks_after" -eq 0 ] && \
   [ ! -e "$STATE/v4_chain" ] && [ ! -e "$STATE/v6_chain" ] && \
   grep -qF "iptables -D OUTPUT -m owner --uid-owner 998 -j AIDEV-RUNNER-HOST-OUT" "$FW_LOG" && \
   grep -qF "iptables -F AIDEV-RUNNER-HOST-OUT" "$FW_LOG" && \
   grep -qF "iptables -X AIDEV-RUNNER-HOST-OUT" "$FW_LOG" && \
   grep -qF "ip6tables -D OUTPUT -m owner --uid-owner 998 -j AIDEV-RUNNER-HOST-OUT" "$FW_LOG" && \
   grep -qF "ip6tables -F AIDEV-RUNNER-HOST-OUT" "$FW_LOG" && \
   grep -qF "ip6tables -X AIDEV-RUNNER-HOST-OUT" "$FW_LOG"; then
  ok "remove deletes OUTPUT hooks, flushes and removes AIDEV-RUNNER-HOST-OUT for v4 and v6"
else
  bad "remove failed (rc=$rm_rc)" "$(cat "$FW_LOG")"
fi

if grep -qE 'DOCKER-USER|AIDEV-RUNNER([^ -]|$)|AIDEV-RUNNER-IN|\bINPUT\b' "$FW_LOG"; then
  bad "remove touched unrelated chains" "$(cat "$FW_LOG")"
else
  ok "remove does not touch DOCKER-USER, AIDEV-RUNNER, or INPUT"
fi

# ---------- 5. Link-local / metadata 169.254.169.254 in allowlist is STILL preceded by DROP 169.254.0.0/16 ----------
META_FIXTURE="$TMP/meta.allow"
cat > "$META_FIXTURE" <<'EOF'
169.254.169.254 tcp 80
EOF
reset_fw
meta_out="$(bash "$SCRIPT" --allow-file "$META_FIXTURE" --dry-run 2>&1)"
meta_drop_line="$(printf '%s\n' "$meta_out" | grep -n -F "iptables -A AIDEV-RUNNER-HOST-OUT -d 169.254.0.0/16 -j DROP" | cut -d: -f1)"
meta_accept_line="$(printf '%s\n' "$meta_out" | grep -n -F "iptables -A AIDEV-RUNNER-HOST-OUT -p tcp -d 169.254.169.254 --dport 80 -m conntrack --ctstate NEW -j ACCEPT" | cut -d: -f1)"

if [ -n "$meta_drop_line" ] && [ -n "$meta_accept_line" ] && [ "$meta_drop_line" -lt "$meta_accept_line" ]; then
  ok "DROP 169.254.0.0/16 precedes ACCEPT for 169.254.169.254"
else
  bad "DROP 169.254.0.0/16 must precede ACCEPT 169.254.169.254 (drop=$meta_drop_line accept=$meta_accept_line)" "$meta_out"
fi

# ---------- 6. Reject invalid allowlist entries (exit 2, zero iptables calls) ----------
reject_allow() {
  local desc="$1" content="$2"
  local bad_file="$TMP/bad.allow"
  printf '%s\n' "$content" > "$bad_file"
  reset_fw
  local out rc
  out="$(bash "$SCRIPT" --allow-file "$bad_file" --apply 2>&1)"; rc=$?
  if [ "$rc" -eq 2 ] && [ ! -s "$FW_LOG" ]; then
    ok "rejects $desc (exit=2, 0 iptables calls)"
  else
    bad "rejects $desc (exit=$rc, log_bytes=$(wc -c < "$FW_LOG"))" "$out"
  fi
}

reject_allow "invalid IPv4 octet"        "256.0.0.1 tcp 443"
reject_allow "incomplete IPv4"           "203.0.113 tcp 443"
reject_allow "port 0"                    "203.0.113.10 tcp 0"
reject_allow "port 65536"                "203.0.113.10 tcp 65536"
reject_allow "non-numeric port"          "203.0.113.10 tcp https"
reject_allow "unsupported protocol icmp" "203.0.113.10 icmp 8"
reject_allow "IPv6 address"              "2001:db8::1 tcp 443"
reject_allow "IPv6 CIDR"                 "::/0 tcp 443"
reject_allow "0.0.0.0/0"                 "0.0.0.0/0 tcp 443"
reject_allow "prefix shorter than /8"    "10.0.0.0/7 tcp 443"
reject_allow "0.0.0.0/8"                 "0.0.0.0/8 tcp 443"
reject_allow "domain name"               "github.com tcp 443"
reject_allow "missing port"              "203.0.113.10 tcp"
reject_allow "extra field"               "203.0.113.10 tcp 443 extra"

# ---------- 7. Missing user, non-root apply/remove, bad args ----------
reset_fw
out="$(bash "$SCRIPT" --allow-file "$FIXTURE" --user missinguser --dry-run 2>&1)"; rc=$?
if [ "$rc" -ne 0 ] && [ ! -s "$FW_LOG" ]; then
  ok "fails when target user does not exist (exit=$rc)"
else
  bad "should fail when target user does not exist (exit=$rc)" "$out"
fi

reset_fw
out="$(FAKE_EUID=1000 bash "$SCRIPT" --allow-file "$FIXTURE" --apply 2>&1)"; rc=$?
if [ "$rc" -eq 1 ] && [ ! -s "$FW_LOG" ]; then
  ok "apply fails when not root (exit=1, 0 iptables calls)"
else
  bad "apply should fail when not root (exit=$rc)" "$out"
fi

reset_fw
out="$(FAKE_EUID=1000 bash "$SCRIPT" --remove 2>&1)"; rc=$?
if [ "$rc" -eq 1 ] && [ ! -s "$FW_LOG" ]; then
  ok "remove fails when not root (exit=1, 0 iptables calls)"
else
  bad "remove should fail when not root (exit=$rc)" "$out"
fi

reset_fw
out="$(FAKE_EUID=1000 bash "$SCRIPT" --allow-file "$FIXTURE" --dry-run 2>&1)"; rc=$?
if [ "$rc" -eq 0 ] && [ ! -s "$FW_LOG" ]; then
  ok "dry-run succeeds without root"
else
  bad "dry-run should succeed without root (exit=$rc)" "$out"
fi

reset_fw
out="$(bash "$SCRIPT" --allow-file "$TMP/does-not-exist.allow" --dry-run 2>&1)"; rc=$?
if [ "$rc" -eq 2 ] && [ ! -s "$FW_LOG" ]; then
  ok "rejects missing allow-file (exit=2)"
else
  bad "should reject missing allow-file (exit=$rc)" "$out"
fi

# ---------- 8. Custom --user resolves UID dynamically ----------
reset_fw
custom_out="$(FAKE_TARGET_UID=1234 bash "$SCRIPT" --allow-file "$FIXTURE" --user customworker --dry-run 2>&1)"
if grep -qF -- "--uid-owner 1234" <<<"$custom_out"; then
  ok "--user resolves target UID dynamically"
else
  bad "--user did not use resolved UID" "$custom_out"
fi

# ---------- 9. Static security checks ----------
non_comments="$(grep -v -E '^[[:space:]]*#' "$SCRIPT")"
if grep -qE '\beval\b' <<<"$non_comments"; then
  bad "script must not contain eval"
else
  ok "static: no eval in script"
fi

if grep -qE '(^|[[:space:]])(source|\.)[[:space:]]' <<<"$non_comments"; then
  bad "script must not source any file"
else
  ok "static: does not source allowlist or any file"
fi

if grep -qE '(sh|bash)[[:space:]]+-c' <<<"$non_comments"; then
  bad "script must not run sh -c / bash -c"
else
  ok "static: no sh -c / bash -c"
fi

if grep -qE 'remote-worker\.env|worker-token|\.pgpass|ANTHROPIC_API_KEY|DATABASE_URL' <<<"$non_comments"; then
  bad "script must not reference env, token, or secret files"
else
  ok "static: does not read env, token, or secret files"
fi

if grep -qE 'iptables[[:space:]]+-F[[:space:]]*$|iptables[[:space:]]+-P[[:space:]]+OUTPUT' <<<"$non_comments"; then
  bad "script must not flush all chains or change OUTPUT policy"
else
  ok "static: does not flush whole table or change OUTPUT policy"
fi

echo "---"
echo "test_runner_host_egress: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
