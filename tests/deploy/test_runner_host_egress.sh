#!/usr/bin/env bash
# Tests for deploy/runner/host-egress-firewall.sh and deploy/runner/host-egress.allow.example (D6-9 / D6-9-r2).
# Uses fake iptables, ip6tables, iptables-restore, ip6tables-restore, and id on PATH;
# requires no root or real kernel netfilter.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SCRIPT="$ROOT/deploy/runner/host-egress-firewall.sh"
ALLOW_EXAMPLE="$ROOT/deploy/runner/host-egress.allow.example"

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
BIN="$TMP/bin"
STATE="$TMP/state"
mkdir -p "$BIN" "$STATE"
export FW_LOG="$TMP/fw.log"
export FW_RESTORE_V4_LOG="$TMP/fw_restore_v4.log"
export FW_RESTORE_V6_LOG="$TMP/fw_restore_v6.log"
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
  local tool="$1" prefix="$2" fail_var="$3"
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

fail_pat="\${FAKE_FAIL_ON_PATTERN:-}"
if [ -z "\$fail_pat" ]; then
  fail_pat="\${$fail_var:-}"
fi
if [ -n "\$fail_pat" ] && [ "\$1" = "-A" ] && grep -qE -- "\$fail_pat" <<<"\$line"; then
  echo "fake $tool: simulated rule error matching '\$fail_pat'" >&2
  exit 1
fi

chain_dir="\$FW_STATE/${prefix}_chains"
hook_file="\$FW_STATE/${prefix}_hooks"
mkdir -p "\$chain_dir"

case "\$1" in
  -N)
    [ -e "\$chain_dir/\$2" ] && exit 1
    : > "\$chain_dir/\$2"
    exit 0
    ;;
  -F)
    [ -e "\$chain_dir/\$2" ] || exit 1
    : > "\$chain_dir/\$2"
    exit 0
    ;;
  -X)
    [ -e "\$chain_dir/\$2" ] || exit 1
    rm -f "\$chain_dir/\$2"
    exit 0
    ;;
  -E)
    [ -e "\$chain_dir/\$2" ] || exit 1
    [ -e "\$chain_dir/\$3" ] && exit 1
    mv "\$chain_dir/\$2" "\$chain_dir/\$3"
    if [ -f "\$hook_file" ]; then
      sed "s/-j \$2\$/-j \$3/" "\$hook_file" > "\$hook_file.tmp" && mv "\$hook_file.tmp" "\$hook_file"
    fi
    exit 0
    ;;
  -L)
    [ -e "\$chain_dir/\$2" ] && exit 0
    exit 1
    ;;
  -S)
    [ -e "\$chain_dir/\$2" ] || exit 1
    echo "-N \$2"
    cat "\$chain_dir/\$2"
    exit 0
    ;;
  -C)
    # Match hook on OUTPUT: -C OUTPUT -m owner --uid-owner <uid> -j <chain>
    if [ -f "\$hook_file" ]; then
      target="\${*:2}"
      grep -qxF -- "\$target" "\$hook_file" && exit 0
    fi
    exit 1
    ;;
  -I)
    # -I OUTPUT 1 -m owner --uid-owner <uid> -j <chain>
    spec="\${*:4}"
    rule="\${2} \${spec}"
    # Store as "OUTPUT -m owner ..."
    echo "\${2} \${*:4}" > "\$hook_file.tmp"
    [ -f "\$hook_file" ] && cat "\$hook_file" >> "\$hook_file.tmp"
    mv "\$hook_file.tmp" "\$hook_file"
    exit 0
    ;;
  -D)
    if [ -f "\$hook_file" ]; then
      target="\${*:2}"
      if grep -qxF -- "\$target" "\$hook_file"; then
        grep -vxF -- "\$target" "\$hook_file" > "\$hook_file.tmp" || true
        mv "\$hook_file.tmp" "\$hook_file"
        exit 0
      fi
    fi
    exit 1
    ;;
  -A)
    [ -e "\$chain_dir/\$2" ] || exit 1
    echo "\${line#$tool }" >> "\$chain_dir/\$2"
    exit 0
    ;;
esac
exit 1
EOF
  chmod +x "$BIN/$tool"
}

make_fake_restore() {
  local tool="$1" prefix="$2" rlog="$3" fail_var="$4"
  cat > "$BIN/$tool" <<EOF
#!/usr/bin/env bash
echo "$tool \$*" >> "\$FW_LOG"
noflush=0
for a in "\$@"; do
  [ "\$a" = "--noflush" ] && noflush=1
done
if [ "\$noflush" -ne 1 ]; then
  echo "fake $tool: --noflush is required to avoid flushing other chains" >&2
  exit 1
fi

chain_dir="\$FW_STATE/${prefix}_chains"
hook_file="\$FW_STATE/${prefix}_hooks"
mkdir -p "\$chain_dir"

fail_pat="\${FAKE_FAIL_ON_PATTERN:-}"
if [ -z "\$fail_pat" ]; then
  fail_pat="\${$fail_var:-}"
fi

stage_dir="\$(mktemp -d)"
trap 'rm -rf "\$stage_dir"' EXIT
cp -r "\$chain_dir" "\$stage_dir/chains"
if [ -f "\$hook_file" ]; then
  cp "\$hook_file" "\$stage_dir/hooks"
else
  : > "\$stage_dir/hooks"
fi

in_filter=0
committed=0
raw_buf=""
while IFS= read -r raw_line || [ -n "\$raw_line" ]; do
  raw_line="\${raw_line%\$'\r'}"
  raw_buf="\${raw_buf}\${raw_line}"\$'\n'
  if [[ "\$raw_line" =~ ^[[:space:]]*(#|$) ]]; then
    continue
  fi
  if [ -n "\$fail_pat" ] && grep -qE -- "\$fail_pat" <<<"\$raw_line"; then
    echo "fake $tool: simulated error on line matching '\$fail_pat'" >&2
    exit 1
  fi
  if [ "\$raw_line" = "*filter" ]; then
    in_filter=1
    continue
  fi
  if [ "\$raw_line" = "COMMIT" ]; then
    [ "\$in_filter" -eq 1 ] || { echo "fake $tool: COMMIT outside table" >&2; exit 1; }
    committed=1
    break
  fi
  [ "\$in_filter" -eq 1 ] || { echo "fake $tool: rule before *filter" >&2; exit 1; }

  if [[ "\$raw_line" =~ ^:([^[:space:]]+)[[:space:]]+-[[:space:]]+\[[0-9]+:[0-9]+\]$ ]]; then
    cname="\${BASH_REMATCH[1]}"
    [ -e "\$stage_dir/chains/\$cname" ] || : > "\$stage_dir/chains/\$cname"
  elif [[ "\$raw_line" =~ ^-F[[:space:]]+([^[:space:]]+)$ ]]; then
    cname="\${BASH_REMATCH[1]}"
    [ -e "\$stage_dir/chains/\$cname" ] || { echo "fake $tool: missing chain \$cname" >&2; exit 1; }
    : > "\$stage_dir/chains/\$cname"
  elif [[ "\$raw_line" =~ ^-A[[:space:]]+([^[:space:]]+)[[:space:]]+ ]]; then
    cname="\${BASH_REMATCH[1]}"
    [ -e "\$stage_dir/chains/\$cname" ] || { echo "fake $tool: missing chain \$cname" >&2; exit 1; }
    echo "\$raw_line" >> "\$stage_dir/chains/\$cname"
  elif [[ "\$raw_line" =~ ^-I[[:space:]]+OUTPUT[[:space:]]+1[[:space:]]+(.+)$ ]]; then
    spec="OUTPUT \${BASH_REMATCH[1]}"
    { echo "\$spec"; cat "\$stage_dir/hooks"; } > "\$stage_dir/hooks.tmp"
    mv "\$stage_dir/hooks.tmp" "\$stage_dir/hooks"
  else
    echo "fake $tool: unsupported restore line: \$raw_line" >&2
    exit 1
  fi
done

if [ "\$committed" -ne 1 ]; then
  echo "fake $tool: missing COMMIT" >&2
  exit 1
fi

printf '%s' "\$raw_buf" >> "$rlog"
rm -rf "\$chain_dir"
cp -r "\$stage_dir/chains" "\$chain_dir"
cp "\$stage_dir/hooks" "\$hook_file"
exit 0
EOF
  chmod +x "$BIN/$tool"
}

make_fake_ipt iptables v4 FAKE_FAIL_V4_PATTERN
make_fake_ipt ip6tables v6 FAKE_FAIL_V6_PATTERN
make_fake_restore iptables-restore v4 "\$FW_RESTORE_V4_LOG" FAKE_FAIL_V4_PATTERN
make_fake_restore ip6tables-restore v6 "\$FW_RESTORE_V6_LOG" FAKE_FAIL_V6_PATTERN
chmod +x "$BIN/id"
export PATH="$BIN:$PATH"

reset_fw() {
  rm -rf "$STATE"/*
  : > "$FW_LOG"
  : > "$FW_RESTORE_V4_LOG"
  : > "$FW_RESTORE_V6_LOG"
}

hook_count() {
  local prefix="$1"
  if [ ! -f "$STATE/${prefix}_hooks" ]; then
    echo 0
    return
  fi
  grep -c . "$STATE/${prefix}_hooks" || true
}

# Verify no hook in OUTPUT points to a chain that is missing a final -j REJECT rule.
check_no_open_hook() {
  local prefix="$1"
  local hf="$STATE/${prefix}_hooks"
  local cdir="$STATE/${prefix}_chains"
  [ -f "$hf" ] || return 0
  while IFS= read -r hline || [ -n "$hline" ]; do
    [ -n "$hline" ] || continue
    local cname
    cname="$(awk '{print $NF}' <<<"$hline")"
    if [ ! -f "$cdir/$cname" ]; then
      echo "hook '$hline' points to missing chain '$cname'"
      return 1
    fi
    local last
    last="$(tail -n 1 "$cdir/$cname")"
    if ! grep -qE -- "^-A $cname .*-j REJECT([[:space:]]|\$)|^-A $cname -j REJECT$" <<<"$last"; then
      echo "hook '$hline' points to chain '$cname' whose last rule is '$last' (missing REJECT)"
      return 1
    fi
  done < "$hf"
  return 0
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

v4_dry_frag="$(awk '/^# iptables-restore/{flag=1; next} /^# ip6tables-restore/{flag=0} flag && !/^#/{print}' <<<"$dry_out")"
v6_dry_frag="$(awk '/^# ip6tables-restore/{flag=1; next} flag && !/^#/{print}' <<<"$dry_out")"

v4_dry_rules="$(grep -E '^-A AIDEV-RUNNER-HOST-OUT ' <<<"$v4_dry_frag")"
expected_v4="-A AIDEV-RUNNER-HOST-OUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
-A AIDEV-RUNNER-HOST-OUT -o lo -j ACCEPT
-A AIDEV-RUNNER-HOST-OUT -d 169.254.0.0/16 -j DROP
-A AIDEV-RUNNER-HOST-OUT -p tcp -d 10.20.0.5 --dport 443 -m conntrack --ctstate NEW -j ACCEPT
-A AIDEV-RUNNER-HOST-OUT -p tcp -d 192.0.2.0/24 --dport 443 -m conntrack --ctstate NEW -j ACCEPT
-A AIDEV-RUNNER-HOST-OUT -p udp -d 198.51.100.53 --dport 53 -m conntrack --ctstate NEW -j ACCEPT
-A AIDEV-RUNNER-HOST-OUT -m limit --limit 5/min --limit-burst 10 -j LOG --log-prefix \"aidev-host-out: \"
-A AIDEV-RUNNER-HOST-OUT -j REJECT"

if [ "$v4_dry_rules" = "$expected_v4" ]; then
  ok "dry-run IPv4 rules follow exact order: established -> lo -> drop link-local -> allowlist -> log -> reject"
else
  bad "dry-run IPv4 rules mismatch" "$v4_dry_rules"
fi

v6_dry_rules="$(grep -E '^-A AIDEV-RUNNER-HOST-OUT ' <<<"$v6_dry_frag")"
expected_v6="-A AIDEV-RUNNER-HOST-OUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
-A AIDEV-RUNNER-HOST-OUT -o lo -j ACCEPT
-A AIDEV-RUNNER-HOST-OUT -j REJECT"

if [ "$v6_dry_rules" = "$expected_v6" ]; then
  ok "dry-run IPv6 rules follow exact order: established -> lo -> reject"
else
  bad "dry-run IPv6 rules mismatch" "$v6_dry_rules"
fi

if grep -qF -- "-I OUTPUT 1 -m owner --uid-owner 998 -j AIDEV-RUNNER-HOST-OUT" <<<"$v4_dry_frag" && \
   grep -qF -- "-I OUTPUT 1 -m owner --uid-owner 998 -j AIDEV-RUNNER-HOST-OUT" <<<"$v6_dry_frag"; then
  ok "dry-run shows OUTPUT owner hook for v4 and v6"
else
  bad "dry-run missing OUTPUT owner hook" "$dry_out"
fi

# ---------- 2. Dry-run and initial apply produce the EXACT same fragments & rules ----------
reset_fw
apply_out="$(bash "$SCRIPT" --allow-file "$FIXTURE" --apply 2>&1)"
apply_rc=$?
v4_apply_frag="$(cat "$FW_RESTORE_V4_LOG")"
v6_apply_frag="$(cat "$FW_RESTORE_V6_LOG")"

if [ "$apply_rc" -eq 0 ] && [ -n "$v4_dry_frag" ] && [ -n "$v6_dry_frag" ] && [ "$v4_dry_frag" = "$v4_apply_frag" ] && [ "$v6_dry_frag" = "$v6_apply_frag" ]; then
  ok "dry-run and initial apply feed the exact same v4 and v6 fragments to restore --noflush"
else
  bad "dry-run vs apply fragment mismatch (exit=$apply_rc)" "$(diff -u <(printf '%s\n%s\n' "$v4_dry_frag" "$v6_dry_frag") <(printf '%s\n%s\n' "$v4_apply_frag" "$v6_apply_frag") || true)"
fi

v4_state_rules="$(cat "$STATE/v4_chains/AIDEV-RUNNER-HOST-OUT" 2>/dev/null || true)"
v6_state_rules="$(cat "$STATE/v6_chains/AIDEV-RUNNER-HOST-OUT" 2>/dev/null || true)"
if [ "$v4_state_rules" = "$expected_v4" ] && [ "$v6_state_rules" = "$expected_v6" ] && \
   [ "$(hook_count v4)" -eq 1 ] && [ "$(hook_count v6)" -eq 1 ]; then
  ok "final state after apply has exact rule order and exactly one OUTPUT hook for v4 and v6"
else
  bad "final state after apply mismatch" "v4_hooks=$(hook_count v4) v6_hooks=$(hook_count v6) v4=$v4_state_rules"
fi

# ---------- 3. Applying twice (with updated rules) is idempotent on hooks & leaves no temp chains ----------
FIXTURE2="$TMP/valid2.allow"
cat > "$FIXTURE2" <<'EOF'
203.0.113.99 tcp 443
EOF
: > "$FW_LOG"; : > "$FW_RESTORE_V4_LOG"; : > "$FW_RESTORE_V6_LOG"
apply2_out="$(bash "$SCRIPT" --allow-file "$FIXTURE2" --apply 2>&1)"
apply2_rc=$?
v4_hooks="$(hook_count v4)"
v6_hooks="$(hook_count v6)"
v4_inserts="$(grep -c -- '-I OUTPUT ' "$FW_RESTORE_V4_LOG" || true)"
v6_inserts="$(grep -c -- '-I OUTPUT ' "$FW_RESTORE_V6_LOG" || true)"
extra_chains="$(ls -1 "$STATE/v4_chains" "$STATE/v6_chains" 2>/dev/null | grep -v '^AIDEV-RUNNER-HOST-OUT$' | grep -v ':$' | grep -v '^$' || true)"

if [ "$apply2_rc" -eq 0 ] && [ "$v4_hooks" -eq 1 ] && [ "$v6_hooks" -eq 1 ] && \
   [ "$v4_inserts" -eq 0 ] && [ "$v6_inserts" -eq 0 ] && \
   grep -qF "203.0.113.99" "$STATE/v4_chains/AIDEV-RUNNER-HOST-OUT" && \
   ! grep -qF "10.20.0.5" "$STATE/v4_chains/AIDEV-RUNNER-HOST-OUT" && \
   [ ! -e "$STATE/v4_chains/AIDEV-RUNNER-HOST-OUT-NEW" ] && [ ! -e "$STATE/v6_chains/AIDEV-RUNNER-HOST-OUT-NEW" ]; then
  ok "applying twice replaces rules cleanly, keeps 1 OUTPUT hook, and leaves no temp chains"
else
  bad "second apply failed (rc=$apply2_rc v4_hooks=$v4_hooks v6_hooks=$v6_hooks v4_ins=$v4_inserts v6_ins=$v6_inserts)" "$(cat "$FW_RESTORE_V4_LOG")"
fi

# ---------- 4. Failure mid-apply on FRESH install never leaves an open hook ----------
for fail_pat in "LOG" "-j REJECT"; do
  reset_fw
  err_out="$(FAKE_FAIL_ON_PATTERN="$fail_pat" bash "$SCRIPT" --allow-file "$FIXTURE" --apply 2>&1)"
  err_rc=$?
  open_msg="$(check_no_open_hook v4 2>&1)"; open_rc=$?
  if [ "$err_rc" -eq 1 ] && [ "$open_rc" -eq 0 ] && [ "$(hook_count v4)" -eq 0 ] && [ ! -e "$STATE/v4_chains/AIDEV-RUNNER-HOST-OUT" ]; then
    ok "fresh install failure on '$fail_pat' exits 1 and leaves 0 hooks / no partial chain"
  else
    bad "fresh install failure on '$fail_pat' left unsafe state (rc=$err_rc hooks=$(hook_count v4) open=$open_msg)" "$err_out"
  fi
done

# ---------- 5. Failure mid-apply when PRIOR rules exist preserves old hook & old rules ----------
for fail_pat in "LOG" "-j REJECT"; do
  reset_fw
  bash "$SCRIPT" --allow-file "$FIXTURE" --apply >/dev/null 2>&1
  err_out="$(FAKE_FAIL_ON_PATTERN="$fail_pat" bash "$SCRIPT" --allow-file "$FIXTURE2" --apply 2>&1)"
  err_rc=$?
  open_msg="$(check_no_open_hook v4 2>&1)"; open_rc=$?
  if [ "$err_rc" -eq 1 ] && [ "$open_rc" -eq 0 ] && [ "$(hook_count v4)" -eq 1 ] && \
     [ "$(cat "$STATE/v4_chains/AIDEV-RUNNER-HOST-OUT")" = "$expected_v4" ] && \
     ! grep -qF "203.0.113.99" "$STATE/v4_chains/AIDEV-RUNNER-HOST-OUT"; then
    ok "re-apply failure on '$fail_pat' exits 1 and preserves prior hook and prior rules (ending with REJECT)"
  else
    bad "re-apply failure on '$fail_pat' broke prior state (rc=$err_rc hooks=$(hook_count v4) open=$open_msg)" "$err_out"
  fi
done

# ---------- 6. IPv4 and IPv6 are independent: IPv6 failure keeps valid IPv4 applied ----------
reset_fw
v6err_out="$(FAKE_FAIL_V6_PATTERN="-j REJECT" bash "$SCRIPT" --allow-file "$FIXTURE" --apply 2>&1)"
v6err_rc=$?
if [ "$v6err_rc" -eq 1 ] && [ "$(hook_count v4)" -eq 1 ] && \
   [ "$(cat "$STATE/v4_chains/AIDEV-RUNNER-HOST-OUT" 2>/dev/null)" = "$expected_v4" ] && \
   [ "$(hook_count v6)" -eq 0 ] && grep -qiE 'ip6tables|IPv6' <<<"$v6err_out"; then
  ok "IPv6 failure exits 1 with clear error while preserving applied IPv4 rules"
else
  bad "IPv4/IPv6 independence check failed (rc=$v6err_rc v4_hooks=$(hook_count v4) v6_hooks=$(hook_count v6))" "$v6err_out"
fi

# ---------- 7. Remove cleans up hooks and chains (v4/v6) without touching other chains ----------
reset_fw
bash "$SCRIPT" --allow-file "$FIXTURE" --apply >/dev/null 2>&1
: > "$FW_LOG"
rm_out="$(bash "$SCRIPT" --remove 2>&1)"
rm_rc=$?
v4_hooks_after="$(hook_count v4)"
v6_hooks_after="$(hook_count v6)"

if [ "$rm_rc" -eq 0 ] && [ "$v4_hooks_after" -eq 0 ] && [ "$v6_hooks_after" -eq 0 ] && \
   [ ! -e "$STATE/v4_chains/AIDEV-RUNNER-HOST-OUT" ] && [ ! -e "$STATE/v6_chains/AIDEV-RUNNER-HOST-OUT" ] && \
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

# ---------- 8. Link-local / metadata 169.254.169.254 in allowlist is STILL preceded by DROP 169.254.0.0/16 ----------
META_FIXTURE="$TMP/meta.allow"
cat > "$META_FIXTURE" <<'EOF'
169.254.169.254 tcp 80
EOF
reset_fw
meta_out="$(bash "$SCRIPT" --allow-file "$META_FIXTURE" --dry-run 2>&1)"
meta_drop_line="$(printf '%s\n' "$meta_out" | grep -n -F -- "-A AIDEV-RUNNER-HOST-OUT -d 169.254.0.0/16 -j DROP" | cut -d: -f1)"
meta_accept_line="$(printf '%s\n' "$meta_out" | grep -n -F -- "-A AIDEV-RUNNER-HOST-OUT -p tcp -d 169.254.169.254 --dport 80 -m conntrack --ctstate NEW -j ACCEPT" | cut -d: -f1)"

if [ -n "$meta_drop_line" ] && [ -n "$meta_accept_line" ] && [ "$meta_drop_line" -lt "$meta_accept_line" ]; then
  ok "DROP 169.254.0.0/16 precedes ACCEPT for 169.254.169.254"
else
  bad "DROP 169.254.0.0/16 must precede ACCEPT 169.254.169.254 (drop=$meta_drop_line accept=$meta_accept_line)" "$meta_out"
fi

# ---------- 9. Reject invalid allowlist entries (exit 2, zero iptables calls) ----------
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

# ---------- 10. Missing user, non-root apply/remove, bad args ----------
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

# ---------- 11. Custom --user resolves UID dynamically ----------
reset_fw
custom_out="$(FAKE_TARGET_UID=1234 bash "$SCRIPT" --allow-file "$FIXTURE" --user customworker --dry-run 2>&1)"
if grep -qF -- "--uid-owner 1234" <<<"$custom_out"; then
  ok "--user resolves target UID dynamically"
else
  bad "--user did not use resolved UID" "$custom_out"
fi

# ---------- 12. Static security checks ----------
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

if grep -qE '"\$restore_cmd"[[:space:]]+--noflush' <<<"$non_comments" && \
   ! grep -E 'ip6?tables-restore' <<<"$non_comments" | grep -vE 'for tool in|apply_family|die_runtime|echo ' | grep -vqE -- '--noflush'; then
  ok "static: every restore invocation uses --noflush"
else
  bad "static: ip(6)tables-restore must always pass --noflush"
fi

echo "---"
echo "test_runner_host_egress: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
