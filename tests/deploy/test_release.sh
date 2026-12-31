#!/usr/bin/env bash
# Tests for deploy/release.sh using fake docker, backup.sh, deploy.sh, smoke.sh, stat on PATH.
# No docker daemon, database, or network needed. Test data is synthetic.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SCRIPT="$ROOT/deploy/release.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

mkdir -p "$TMP/bin" "$TMP/deploy" "$TMP/backups" "$TMP/etc"

D1="sha256:$(printf 'a%.0s' {1..64})"
D2="sha256:$(printf 'b%.0s' {1..64})"
API="ghcr.io/example-org/aidevteam-api@$D1"
WEB="ghcr.io/example-org/aidevteam-web@$D2"
APPROVAL="https://github.com/example-org/aidevteam/pull/12#issuecomment-1001"
APP_ENV_MARKER="FAKE_APP_ENV_SECRET_DO_NOT_LEAK_99999"

printf 'APP_SECRET=%s\nGITHUB_ISSUES_ENABLED=false\n' "$APP_ENV_MARKER" > "$TMP/etc/app.env"
chmod 600 "$TMP/etc/app.env"

# Fake flock when missing (e.g., Windows Git Bash)
if ! command -v flock >/dev/null 2>&1; then
  cat > "$TMP/bin/flock" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
  chmod +x "$TMP/bin/flock"
fi

# Fake stat wrapper: reports root (uid 0) and safe mode 600 by default, or delegates for other scenarios.
cat > "$TMP/bin/stat" <<'EOF'
#!/usr/bin/env bash
set -uo pipefail
fmt=""
target=""
while [ $# -gt 0 ]; do
  case "$1" in
    -c) fmt="$2"; shift 2 ;;
    *)  target="$1"; shift ;;
  esac
done
if [ "$fmt" = "%u:%a" ]; then
  uid="${FAKE_STAT_UID:-0}"
  mode="${FAKE_STAT_MODE:-600}"
  echo "${uid}:${mode}"
  exit 0
fi
exec /usr/bin/stat -c "$fmt" "$target"
EOF
chmod +x "$TMP/bin/stat"

# Fake docker on PATH: logs calls and simulates pull / flag check / migrate status & up.
cat > "$TMP/bin/docker" <<'EOF'
#!/usr/bin/env bash
set -uo pipefail
log_file="${FAKE_CALL_LOG:-}"
if [ -n "$log_file" ]; then
  printf 'docker %s\n' "$*" >> "$log_file"
fi
[ -n "${FAKE_RAN_MARKER:-}" ] && touch "$FAKE_RAN_MARKER"

sub="${1:-}"
shift || true
case "$sub" in
  pull)
    exit "${FAKE_DOCKER_PULL_RC:-0}"
    ;;
  run)
    # Detect whether this is deploy gate (admin-cli.js release gate), feature-flag check (node -e), or migrate (cli.js status/up)
    is_flag_check=0
    flag_script=""
    is_gate_check=0
    is_record=0
    migrate_cmd=""
    expect_flag_script=0
    for arg in "$@"; do
      if [ "$expect_flag_script" -eq 1 ]; then
        flag_script="$arg"
        expect_flag_script=0
        continue
      fi
      if [ "$arg" = "-e" ]; then
        is_flag_check=1
        expect_flag_script=1
      elif [ "$arg" = "gate" ]; then
        is_gate_check=1
      elif [ "$arg" = "record" ]; then
        is_record=1
      elif [ "$arg" = "status" ] || [ "$arg" = "up" ]; then
        migrate_cmd="$arg"
      fi
    done

    if [ "$is_gate_check" -eq 1 ]; then
      rc="${FAKE_GATE_RC:-0}"
      if [ "$rc" -ne 0 ]; then
        echo "gate=refused reasons=${FAKE_GATE_REASONS:-approval:no_approval}"
        exit "$rc"
      fi
      echo "gate=pass receipt=${FAKE_GATE_RECEIPT:-00000000-0000-4000-8000-000000000999} expires_at=2026-12-06T12:00:00.000Z"
      exit 0
    fi

    if [ "$is_record" -eq 1 ]; then
      if [ "${FAKE_RECORD_RC:-0}" -ne 0 ]; then
        echo "${FAKE_RECORD_OUT:-deployment=refused reasons=superseded}"
        exit "$FAKE_RECORD_RC"
      fi
      echo "${FAKE_RECORD_OUT:-deployment=recorded id=00000000-0000-4000-8000-000000000777 gate_check=42}"
      exit 0
    fi

    if [ "$is_flag_check" -eq 1 ]; then
      if [ -n "${FAKE_ENABLED_FLAGS:-}" ]; then
        while IFS= read -r fk; do
          [ -n "$fk" ] || continue
          case "$flag_script" in
            *"$fk"*) printf '%s\n' "$fk" ;;
          esac
        done <<< "$FAKE_ENABLED_FLAGS"
      fi
      exit 0
    fi

    if [ "$migrate_cmd" = "status" ]; then
      count_file="${FAKE_MIGRATE_COUNT_FILE:-}"
      n=0
      if [ -n "$count_file" ] && [ -f "$count_file" ]; then
        n="$(cat "$count_file")"
      fi
      n=$((n + 1))
      if [ -n "$count_file" ]; then
        printf '%s' "$n" > "$count_file"
      fi

      scenario="${FAKE_MIGRATE_SCENARIO:-normal}"
      if [ "$scenario" = "none_pending" ]; then
        echo '{"applied":["0001_init"],"pending":[]}' >&2
      elif [ "$scenario" = "still_pending_after_up" ]; then
        echo '{"applied":["0001_init"],"pending":["0026_add_x"]}' >&2
      else
        if [ "$n" -eq 1 ]; then
          echo '{"applied":["0001_init"],"pending":["0026_add_x","0027_add_y"]}' >&2
        else
          echo '{"applied":["0001_init","0026_add_x","0027_add_y"],"pending":[]}' >&2
        fi
      fi
      exit 0
    fi

    if [ "$migrate_cmd" = "up" ]; then
      if [ -n "${FAKE_MIGRATE_UP_RC:-}" ] && [ "$FAKE_MIGRATE_UP_RC" -ne 0 ]; then
        echo "migration failed: simulated" >&2
        exit "$FAKE_MIGRATE_UP_RC"
      fi
      echo "applied: 0026, 0027" >&2
      exit 0
    fi
    exit 0
    ;;
  *)
    exit 0
    ;;
esac
EOF
chmod +x "$TMP/bin/docker"

# Fake backup.sh on PATH
cat > "$TMP/bin/backup.sh" <<'EOF'
#!/usr/bin/env bash
set -uo pipefail
[ -n "${FAKE_CALL_LOG:-}" ] && printf 'backup.sh\n' >> "$FAKE_CALL_LOG"
[ -n "${FAKE_PGPASS_LOG:-}" ] && printf 'PGPASSFILE=%s\n' "${PGPASSFILE:-}" >> "$FAKE_PGPASS_LOG"
[ -n "${FAKE_RAN_MARKER:-}" ] && touch "$FAKE_RAN_MARKER"
if [ "${FAKE_BACKUP_RC:-0}" -ne 0 ]; then
  echo "ERROR: simulated backup failure" >&2
  exit "${FAKE_BACKUP_RC}"
fi
sum="$(printf 'c%.0s' {1..64})"
name="aidevteam-20261205T140000Z.dump"
[ -n "${FAKE_BACKUP_EXTRA_LINE:-}" ] && printf '%s\n' "$FAKE_BACKUP_EXTRA_LINE"
printf '2026-12-05T14:00:00Z backup ok file=%s bytes=1024 sha256=%s\n' "$name" "$sum"
EOF
chmod +x "$TMP/bin/backup.sh"

# Fake deploy.sh on PATH
cat > "$TMP/bin/deploy.sh" <<'EOF'
#!/usr/bin/env bash
set -uo pipefail
[ -n "${FAKE_CALL_LOG:-}" ] && printf 'deploy.sh %s\n' "$*" >> "$FAKE_CALL_LOG"
[ -n "${FAKE_RAN_MARKER:-}" ] && touch "$FAKE_RAN_MARKER"
if [ "${FAKE_DEPLOY_RC:-0}" -ne 0 ]; then
  echo "2026-12-05T14:01:00Z operator=root action=deploy result=HEALTH_FAILED" >> "${DEPLOY_DIR}/deploy.log"
  exit "${FAKE_DEPLOY_RC}"
fi
is_dry=0
for arg in "$@"; do
  [ "$arg" = "--dry-run" ] && is_dry=1
done
if [ "$is_dry" -eq 0 ] && [ -n "${DEPLOY_DIR:-}" ]; then
  echo "2026-12-05T14:01:00Z operator=root action=deploy result=OK" >> "${DEPLOY_DIR}/deploy.log"
fi
echo "deploy.sh ok (dry=$is_dry)"
EOF
chmod +x "$TMP/bin/deploy.sh"

# Fake smoke.sh on PATH
cat > "$TMP/bin/smoke.sh" <<'EOF'
#!/usr/bin/env bash
set -uo pipefail
[ -n "${FAKE_CALL_LOG:-}" ] && printf 'smoke.sh %s\n' "$*" >> "$FAKE_CALL_LOG"
[ -n "${FAKE_RAN_MARKER:-}" ] && touch "$FAKE_RAN_MARKER"
if [ "${FAKE_SMOKE_RC:-0}" -ne 0 ]; then
  echo "FAIL api-ready status=503"
  exit "${FAKE_SMOKE_RC}"
fi
echo "PASS api-live"
echo "PASS api-ready"
echo "PASS web-root"
EOF
chmod +x "$TMP/bin/smoke.sh"

write_manual_env() {
  local target="$1"
  cat > "$target" <<EOF
API_IMAGE=$API
WEB_IMAGE=$WEB
HEALTH_URLS="http://127.0.0.1:3001/health/ready http://192.168.250.40:3301/health"
SMOKE_API_URL=http://127.0.0.1:3001
SMOKE_WEB_URL=http://192.168.250.40:3301
PUBLIC_URL=https://aicenter.example.com
BACKUP_DIR=$TMP/backups
PGHOST=192.168.250.40
PGUSER=aidevteam
PGDATABASE=aidevteam
APP_ENV_FILE=$TMP/etc/app.env
EOF
}

write_valid_env() {
  local target="$1"
  write_manual_env "$target"
  cat >> "$target" <<EOF
GATE_ORG=example-org
GATE_PROJECT=aidevteam
MANIFEST_DIGEST=sha256:$(printf 'd%.0s' {1..64})
TARGET_SHA=0123456789abcdef0123456789abcdef01234567
PIPELINE_RUN_ID=900000101
EOF
}

pass=0
fail=0

ok() { echo "PASS  $1"; pass=$((pass + 1)); }
bad() { echo "FAIL  $1"; [ -n "${2:-}" ] && printf '%s\n' "$2" | sed 's/^/      /'; fail=$((fail + 1)); }

run_release() {
  local call_log="$1" ran_marker="$2"; shift 2
  env PATH="$TMP/bin:$PATH" \
    DEPLOY_DIR="$TMP/deploy" \
    COMPOSE_PROJECT="aidevteam-test" \
    FAKE_CALL_LOG="$call_log" \
    FAKE_RAN_MARKER="$ran_marker" \
    bash "$SCRIPT" "$@" </dev/null 2>&1
}

# 1. Valid release-env + --dry-run -> no docker pull, no backup.sh, no migrate up; calls deploy.sh --dry-run
T1_ENV="$TMP/rel1.env"; write_valid_env "$T1_ENV"
T1_LOG="$TMP/t1.log"; T1_MARK="$TMP/t1.mark"; : > "$T1_LOG"; rm -f "$T1_MARK"
out="$(run_release "$T1_LOG" "$T1_MARK" --release-env "$T1_ENV" --approval-ref "$APPROVAL" --dry-run)"; rc=$?
if [ "$rc" -eq 0 ] \
  && ! grep -q "docker pull" "$T1_LOG" \
  && ! grep -q "backup.sh" "$T1_LOG" \
  && ! grep -q "cli.js up" "$T1_LOG" \
  && grep -qE "^deploy\.sh .*--dry-run" "$T1_LOG"; then
  ok "Test 1: valid --dry-run skips pull/backup/migrate and calls deploy.sh --dry-run"
else
  bad "Test 1: dry-run check failed (rc=$rc)" "$out"$'\n'"LOG:"$'\n'"$(cat "$T1_LOG")"
fi

# 2. Release-env with unknown key or $(...) -> die (exit 2), no commands run (marker file not created)
T2_ENV_UNK="$TMP/rel2_unk.env"; write_valid_env "$T2_ENV_UNK"
echo "UNKNOWN_KEY=evil" >> "$T2_ENV_UNK"
T2_LOG="$TMP/t2.log"; T2_MARK="$TMP/t2.mark"; : > "$T2_LOG"; rm -f "$T2_MARK"
out1="$(run_release "$T2_LOG" "$T2_MARK" --release-env "$T2_ENV_UNK" --approval-ref "$APPROVAL")"; rc1=$?

T2_ENV_SUB="$TMP/rel2_sub.env"; write_valid_env "$T2_ENV_SUB"
sed -i 's|^PGHOST=.*|PGHOST=$(touch '"$T2_MARK"')|' "$T2_ENV_SUB"
out2="$(run_release "$T2_LOG" "$T2_MARK" --release-env "$T2_ENV_SUB" --approval-ref "$APPROVAL")"; rc2=$?

if [ "$rc1" -eq 2 ] && grep -qF "unknown key" <<<"$out1" \
  && [ "$rc2" -eq 2 ] && grep -qF "invalid PGHOST" <<<"$out2" \
  && [ ! -e "$T2_MARK" ] && [ ! -s "$T2_LOG" ]; then
  ok "Test 2: rejects unknown key and command substitution without running commands"
else
  bad "Test 2: unknown key or \$(...) not properly blocked (rc1=$rc1 rc2=$rc2 marker=$([ -e "$T2_MARK" ] && echo exists || echo absent))" "$out1"$'\n'"$out2"
fi

# 3. Image with tag instead of digest -> die (exit 2)
T3_ENV="$TMP/rel3.env"; write_valid_env "$T3_ENV"
sed -i 's|@sha256:[0-9a-f]\{64\}|:latest|' "$T3_ENV"
T3_LOG="$TMP/t3.log"; T3_MARK="$TMP/t3.mark"; : > "$T3_LOG"; rm -f "$T3_MARK"
out="$(run_release "$T3_LOG" "$T3_MARK" --release-env "$T3_ENV" --approval-ref "$APPROVAL")"; rc=$?
if [ "$rc" -eq 2 ] && grep -qF "digest required" <<<"$out" && [ ! -e "$T3_MARK" ]; then
  ok "Test 3: rejects tagged image without running commands"
else
  bad "Test 3: tagged image was not rejected (rc=$rc)" "$out"
fi

# 4. Invalid approval-ref -> die (exit 2)
T4_ENV="$TMP/rel4.env"; write_valid_env "$T4_ENV"
T4_LOG="$TMP/t4.log"; T4_MARK="$TMP/t4.mark"; : > "$T4_LOG"; rm -f "$T4_MARK"
out="$(run_release "$T4_LOG" "$T4_MARK" --release-env "$T4_ENV" --approval-ref "https://github.com/example-org/aidevteam/pull/12")"; rc=$?
if [ "$rc" -eq 2 ] && grep -qF -- "--approval-ref must be" <<<"$out" && [ ! -e "$T4_MARK" ]; then
  ok "Test 4: rejects invalid approval-ref without running commands"
else
  bad "Test 4: invalid approval-ref was not rejected (rc=$rc)" "$out"
fi

# 5. Full flow: exact call order pull -> gate -> flags -> backup -> migrate status -> up -> status -> deploy -> smoke -> record
T5_ENV="$TMP/rel5.env"; write_valid_env "$T5_ENV"
T5_LOG="$TMP/t5.log"; T5_MARK="$TMP/t5.mark"; T5_CNT="$TMP/t5.cnt"; : > "$T5_LOG"; rm -f "$T5_MARK" "$T5_CNT"
rm -f "$TMP/deploy/deploy.log"
out="$(FAKE_MIGRATE_COUNT_FILE="$T5_CNT" run_release "$T5_LOG" "$T5_MARK" --release-env "$T5_ENV" --approval-ref "$APPROVAL")"; rc=$?
mapfile -t calls < "$T5_LOG"
expected_order=1
if [ "${#calls[@]}" -eq 11 ] \
  && [[ "${calls[0]}" == "docker pull $API" ]] \
  && [[ "${calls[1]}" == "docker pull $WEB" ]] \
  && [[ "${calls[2]}" == *"admin-cli.js release gate "* ]] \
  && [[ "${calls[3]}" == "docker run --rm --env-file "* ]] \
  && [[ "${calls[4]}" == "backup.sh" ]] \
  && [[ "${calls[5]}" == *"cli.js status" ]] \
  && [[ "${calls[6]}" == *"cli.js up" ]] \
  && [[ "${calls[7]}" == *"cli.js status" ]] \
  && [[ "${calls[8]}" == "deploy.sh "* ]] \
  && [[ "${calls[9]}" == "smoke.sh "*"--public-url https://aicenter.example.com"* ]] \
  && [[ "${calls[10]}" == "docker run --rm --network host --env-file $TMP/etc/app.env $API node node_modules/@aidevteam/db/dist/admin-cli.js release deployment record example-org aidevteam sha256:"*" 0123456789abcdef0123456789abcdef01234567 900000101 $API $WEB 00000000-0000-4000-8000-000000000999 --health passed --smoke passed --public-smoke passed" ]] \
  && grep -qF "deployment_record: recorded id=00000000-0000-4000-8000-000000000777" <<<"$out"; then
  expected_order=0
fi
if [ "$rc" -eq 0 ] && [ "$expected_order" -eq 0 ]; then
  ok "Test 5: full flow calls pull -> gate -> flags -> backup -> status -> up -> status -> deploy -> smoke -> record in order"
else
  bad "Test 5: full flow failed or wrong order (rc=$rc, count=${#calls[@]})" "$out"$'\n'"CALLS:"$'\n'"$(cat "$T5_LOG")"
fi

# 6. backup.sh fails -> no migrate, no deploy
T6_ENV="$TMP/rel6.env"; write_valid_env "$T6_ENV"
T6_LOG="$TMP/t6.log"; T6_MARK="$TMP/t6.mark"; : > "$T6_LOG"; rm -f "$T6_MARK"
out="$(FAKE_BACKUP_RC=2 run_release "$T6_LOG" "$T6_MARK" --release-env "$T6_ENV" --approval-ref "$APPROVAL")"; rc=$?
if [ "$rc" -ne 0 ] \
  && grep -q "^backup.sh$" "$T6_LOG" \
  && ! grep -q "dist/cli.js" "$T6_LOG" \
  && ! grep -q "^deploy.sh" "$T6_LOG"; then
  ok "Test 6: backup failure stops before migrate and deploy"
else
  bad "Test 6: backup failure did not stop pipeline (rc=$rc)" "$out"$'\n'"$(cat "$T6_LOG")"
fi

# 7. Migrate still has pending after up -> no deploy
T7_ENV="$TMP/rel7.env"; write_valid_env "$T7_ENV"
T7_LOG="$TMP/t7.log"; T7_MARK="$TMP/t7.mark"; T7_CNT="$TMP/t7.cnt"; : > "$T7_LOG"; rm -f "$T7_MARK" "$T7_CNT"
out="$(FAKE_MIGRATE_SCENARIO=still_pending_after_up FAKE_MIGRATE_COUNT_FILE="$T7_CNT" run_release "$T7_LOG" "$T7_MARK" --release-env "$T7_ENV" --approval-ref "$APPROVAL")"; rc=$?
if [ "$rc" -ne 0 ] \
  && grep -q "cli.js up" "$T7_LOG" \
  && ! grep -q "^deploy.sh" "$T7_LOG"; then
  ok "Test 7: remaining pending migrations after up aborts before deploy"
else
  bad "Test 7: pending migrations after up did not abort deploy (rc=$rc)" "$out"$'\n'"$(cat "$T7_LOG")"
fi

# 8. deploy.sh exits non-zero -> no smoke, non-zero exit
T8_ENV="$TMP/rel8.env"; write_valid_env "$T8_ENV"
T8_LOG="$TMP/t8.log"; T8_MARK="$TMP/t8.mark"; T8_CNT="$TMP/t8.cnt"; : > "$T8_LOG"; rm -f "$T8_MARK" "$T8_CNT"
out="$(FAKE_DEPLOY_RC=1 FAKE_MIGRATE_COUNT_FILE="$T8_CNT" run_release "$T8_LOG" "$T8_MARK" --release-env "$T8_ENV" --approval-ref "$APPROVAL")"; rc=$?
if [ "$rc" -ne 0 ] \
  && grep -q "^deploy.sh" "$T8_LOG" \
  && ! grep -q "^smoke.sh" "$T8_LOG"; then
  ok "Test 8: deploy.sh failure skips smoke and exits non-zero"
else
  bad "Test 8: deploy.sh failure did not stop before smoke (rc=$rc)" "$out"$'\n'"$(cat "$T8_LOG")"
fi

# 9. Feature flag enabled and stdin is not a TTY -> die before backup
T9_ENV="$TMP/rel9.env"; write_valid_env "$T9_ENV"
T9_LOG="$TMP/t9.log"; T9_MARK="$TMP/t9.mark"; : > "$T9_LOG"; rm -f "$T9_MARK"
out="$(FAKE_ENABLED_FLAGS="GITHUB_ISSUES_ENABLED" run_release "$T9_LOG" "$T9_MARK" --release-env "$T9_ENV" --approval-ref "$APPROVAL")"; rc=$?
if [ "$rc" -eq 2 ] && grep -qF "stdin is not a TTY" <<<"$out" && ! grep -q "^backup.sh" "$T9_LOG" && ! grep -q "^deploy.sh" "$T9_LOG"; then
  ok "Test 9: enabled feature flag on non-TTY dies before backup"
else
  bad "Test 9: enabled feature flag on non-TTY did not die before backup (rc=$rc)" "$out"$'\n'"$(cat "$T9_LOG")"
fi

# 10. Summary output does not contain marker placed in fake app.env
T10_ENV="$TMP/rel10.env"; write_valid_env "$T10_ENV"
T10_LOG="$TMP/t10.log"; T10_MARK="$TMP/t10.mark"; T10_CNT="$TMP/t10.cnt"; : > "$T10_LOG"; rm -f "$T10_MARK" "$T10_CNT"
out="$(FAKE_MIGRATE_COUNT_FILE="$T10_CNT" run_release "$T10_LOG" "$T10_MARK" --release-env "$T10_ENV" --approval-ref "$APPROVAL")"; rc=$?
if [ "$rc" -eq 0 ] \
  && ! grep -qF "$APP_ENV_MARKER" <<<"$out" \
  && grep -qF "$API" <<<"$out" \
  && grep -qF "aidevteam-20261205T140000Z.dump" <<<"$out"; then
  ok "Test 10: summary includes expected metadata and never leaks app.env contents"
else
  bad "Test 10: summary check failed or leaked app.env marker (rc=$rc)" "$out"
fi

# 11. --skip-public-smoke omits --public-url when calling smoke.sh
T11_ENV="$TMP/rel11.env"; write_valid_env "$T11_ENV"
T11_LOG="$TMP/t11.log"; T11_MARK="$TMP/t11.mark"; T11_CNT="$TMP/t11.cnt"; : > "$T11_LOG"; rm -f "$T11_MARK" "$T11_CNT"
out="$(FAKE_MIGRATE_COUNT_FILE="$T11_CNT" run_release "$T11_LOG" "$T11_MARK" --release-env "$T11_ENV" --approval-ref "$APPROVAL" --skip-public-smoke)"; rc=$?
if [ "$rc" -eq 0 ] && grep -q "^smoke.sh " "$T11_LOG" && ! grep -q -- "--public-url" "$T11_LOG"; then
  ok "Test 11: --skip-public-smoke omits --public-url"
else
  bad "Test 11: --skip-public-smoke failed (rc=$rc)" "$out"$'\n'"$(cat "$T11_LOG")"
fi

# 12. smoke.sh fails -> non-zero exit, no auto-rollback, prints rollback command
T12_ENV="$TMP/rel12.env"; write_valid_env "$T12_ENV"
T12_LOG="$TMP/t12.log"; T12_MARK="$TMP/t12.mark"; T12_CNT="$TMP/t12.cnt"; : > "$T12_LOG"; rm -f "$T12_MARK" "$T12_CNT"
out="$(FAKE_SMOKE_RC=1 FAKE_MIGRATE_COUNT_FILE="$T12_CNT" run_release "$T12_LOG" "$T12_MARK" --release-env "$T12_ENV" --approval-ref "$APPROVAL")"; rc=$?
if [ "$rc" -ne 0 ] && ! grep -q -- "--rollback" "$T12_LOG" && grep -qF -- "--rollback" <<<"$out"; then
  ok "Test 12: smoke failure does not auto-rollback and prints rollback guidance"
else
  bad "Test 12: smoke failure handling wrong (rc=$rc)" "$out"$'\n'"$(cat "$T12_LOG")"
fi

# 13. Non-root or group/other writable release-env -> die (exit 2), no commands run
T13_ENV="$TMP/rel13.env"; write_valid_env "$T13_ENV"
T13_LOG="$TMP/t13.log"; T13_MARK="$TMP/t13.mark"; : > "$T13_LOG"; rm -f "$T13_MARK"
out_uid="$(FAKE_STAT_UID=1000 run_release "$T13_LOG" "$T13_MARK" --release-env "$T13_ENV" --approval-ref "$APPROVAL")"; rc_uid=$?
out_mode="$(FAKE_STAT_MODE=664 run_release "$T13_LOG" "$T13_MARK" --release-env "$T13_ENV" --approval-ref "$APPROVAL")"; rc_mode=$?
if [ "$rc_uid" -eq 2 ] && grep -qF "owned by root" <<<"$out_uid" \
  && [ "$rc_mode" -eq 2 ] && grep -qF "group/other writable" <<<"$out_mode" \
  && [ ! -e "$T13_MARK" ]; then
  ok "Test 13: rejects non-root or group/other writable release-env"
else
  bad "Test 13: permission/ownership check failed (rc_uid=$rc_uid rc_mode=$rc_mode)" "$out_uid"$'\n'"$out_mode"
fi

# 14. .compose-project mismatch -> die before pull/backup/deploy
T14_ENV="$TMP/rel14.env"; write_valid_env "$T14_ENV"
T14_LOG="$TMP/t14.log"; T14_MARK="$TMP/t14.mark"; : > "$T14_LOG"; rm -f "$T14_MARK"
mkdir -p "$TMP/deploy_mismatch"
printf 'aidevteam\n' > "$TMP/deploy_mismatch/.compose-project"
out="$(env PATH="$TMP/bin:$PATH" DEPLOY_DIR="$TMP/deploy_mismatch" COMPOSE_PROJECT="aidevteam-staging" FAKE_CALL_LOG="$T14_LOG" FAKE_RAN_MARKER="$T14_MARK" bash "$SCRIPT" --release-env "$T14_ENV" --approval-ref "$APPROVAL" </dev/null 2>&1)"; rc=$?
if [ "$rc" -eq 2 ] && grep -qF "belongs to compose project" <<<"$out" && [ ! -e "$T14_MARK" ]; then
  ok "Test 14: rejects .compose-project mismatch before running commands"
else
  bad "Test 14: .compose-project mismatch check failed (rc=$rc)" "$out"
fi

# 15. PGPASSFILE (path only) is passed to backup.sh; absent key -> not set; relative path -> die
T15_ENV="$TMP/rel15.env"; write_valid_env "$T15_ENV"; printf 'PGPASSFILE=/etc/aidevteam/test.pgpass\n' >> "$T15_ENV"
T15_PG="$TMP/t15.pg"; : > "$T15_PG"; rm -f "$TMP/t15.cnt"
out="$(FAKE_PGPASS_LOG="$T15_PG" FAKE_MIGRATE_COUNT_FILE="$TMP/t15.cnt" run_release "$TMP/t15.log" "$TMP/t15.mark" --release-env "$T15_ENV" --approval-ref "$APPROVAL")"; rc=$?
T15B_ENV="$TMP/rel15b.env"; write_valid_env "$T15B_ENV"
T15B_PG="$TMP/t15b.pg"; : > "$T15B_PG"; rm -f "$TMP/t15b.cnt"
outb="$(FAKE_PGPASS_LOG="$T15B_PG" FAKE_MIGRATE_COUNT_FILE="$TMP/t15b.cnt" run_release "$TMP/t15b.log" "$TMP/t15b.mark" --release-env "$T15B_ENV" --approval-ref "$APPROVAL")"; rcb=$?
T15C_ENV="$TMP/rel15c.env"; write_valid_env "$T15C_ENV"; printf 'PGPASSFILE=relative/.pgpass\n' >> "$T15C_ENV"
rm -f "$TMP/t15c.mark"
outc="$(run_release "$TMP/t15c.log" "$TMP/t15c.mark" --release-env "$T15C_ENV" --approval-ref "$APPROVAL")"; rcc=$?
if [ "$rc" -eq 0 ] && grep -qx 'PGPASSFILE=/etc/aidevteam/test.pgpass' "$T15_PG" \
  && [ "$rcb" -eq 0 ] && grep -qx 'PGPASSFILE=' "$T15B_PG" \
  && [ "$rcc" -eq 2 ] && grep -qF "invalid PGPASSFILE" <<<"$outc" && [ ! -e "$TMP/t15c.mark" ]; then
  ok "Test 15: PGPASSFILE path is passed to backup.sh only when configured; invalid path refused"
else
  bad "Test 15: PGPASSFILE handling failed (rc=$rc rcb=$rcb rcc=$rcc)" "$out"$'\n'"$outb"$'\n'"$outc"$'\n'"PG:$(cat "$T15_PG") PGB:$(cat "$T15B_PG")"
fi

# 16. All 5 gate keys + gate exit 1 -> stops before backup/migrate/deploy (including --dry-run)
T16_ENV="$TMP/rel16.env"; write_valid_env "$T16_ENV"
T16_LOG="$TMP/t16.log"; T16_MARK="$TMP/t16.mark"; : > "$T16_LOG"; rm -f "$T16_MARK"
out="$(FAKE_GATE_RC=1 run_release "$T16_LOG" "$T16_MARK" --release-env "$T16_ENV" --approval-ref "$APPROVAL")"; rc=$?
T16D_LOG="$TMP/t16d.log"; T16D_MARK="$TMP/t16d.mark"; : > "$T16D_LOG"; rm -f "$T16D_MARK"
out_dry="$(FAKE_GATE_RC=1 run_release "$T16D_LOG" "$T16D_MARK" --release-env "$T16_ENV" --approval-ref "$APPROVAL" --dry-run)"; rc_dry=$?
if [ "$rc" -ne 0 ] && [ "$rc_dry" -ne 0 ] \
  && grep -q "admin-cli.js release gate" "$T16_LOG" \
  && ! grep -q "backup.sh" "$T16_LOG" \
  && ! grep -q "cli.js up" "$T16_LOG" \
  && ! grep -q "deploy.sh" "$T16_LOG" \
  && grep -q "admin-cli.js release gate" "$T16D_LOG" \
  && ! grep -q "deploy.sh" "$T16D_LOG"; then
  ok "Test 16: gate exit 1 stops release.sh before backup/migrate/deploy (including --dry-run)"
else
  bad "Test 16: gate exit 1 did not stop release.sh (rc=$rc rc_dry=$rc_dry)" "$out"$'\n'"LOG:"$'\n'"$(cat "$T16_LOG")"$'\n'"DRY:"$'\n'"$out_dry"
fi

# 17. All 5 gate keys + gate exit 0 -> continues and summary includes gate: pass receipt=...
T17_ENV="$TMP/rel17.env"; write_valid_env "$T17_ENV"
T17_LOG="$TMP/t17.log"; T17_MARK="$TMP/t17.mark"; T17_CNT="$TMP/t17.cnt"; : > "$T17_LOG"; rm -f "$T17_MARK" "$T17_CNT"
FAKE_RECEIPT="11111111-2222-4333-8444-555555555555"
out="$(FAKE_GATE_RECEIPT="$FAKE_RECEIPT" FAKE_MIGRATE_COUNT_FILE="$T17_CNT" run_release "$T17_LOG" "$T17_MARK" --release-env "$T17_ENV" --approval-ref "$APPROVAL")"; rc=$?
if [ "$rc" -eq 0 ] \
  && grep -qF "gate: pass receipt=$FAKE_RECEIPT" <<<"$out" \
  && grep -q "^deploy.sh " "$T17_LOG"; then
  ok "Test 17: gate exit 0 continues and summary includes gate: pass receipt"
else
  bad "Test 17: gate exit 0 summary/flow failed (rc=$rc)" "$out"
fi

# 18. Missing gate keys without --manual-approval -> die before running commands
T18_ENV="$TMP/rel18.env"; write_manual_env "$T18_ENV"
T18_LOG="$TMP/t18.log"; T18_MARK="$TMP/t18.mark"; : > "$T18_LOG"; rm -f "$T18_MARK"
out="$(run_release "$T18_LOG" "$T18_MARK" --release-env "$T18_ENV" --approval-ref "$APPROVAL")"; rc=$?
if [ "$rc" -eq 2 ] && grep -qF "gate keys missing" <<<"$out" && [ ! -e "$T18_MARK" ] && [ ! -s "$T18_LOG" ]; then
  ok "Test 18: missing gate keys without --manual-approval dies before commands"
else
  bad "Test 18: missing gate keys without --manual-approval was not rejected (rc=$rc)" "$out"
fi

# 19. Missing gate keys + --manual-approval -> runs, prints warning, summary includes gate: manual
T19_ENV="$TMP/rel19.env"; write_manual_env "$T19_ENV"
T19_LOG="$TMP/t19.log"; T19_MARK="$TMP/t19.mark"; T19_CNT="$TMP/t19.cnt"; : > "$T19_LOG"; rm -f "$T19_MARK" "$T19_CNT"
out="$(FAKE_MIGRATE_COUNT_FILE="$T19_CNT" run_release "$T19_LOG" "$T19_MARK" --release-env "$T19_ENV" --approval-ref "$APPROVAL" --manual-approval)"; rc=$?
if [ "$rc" -eq 0 ] \
  && grep -qF "MANUAL APPROVAL MODE: gate not run (policy phase 1)" <<<"$out" \
  && grep -qF "gate: manual" <<<"$out" \
  && ! grep -q "admin-cli.js release gate" "$T19_LOG" \
  && grep -q "^deploy.sh " "$T19_LOG"; then
  ok "Test 19: --manual-approval runs with warning and gate: manual summary"
else
  bad "Test 19: --manual-approval flow failed (rc=$rc)" "$out"$'\n'"LOG:"$'\n'"$(cat "$T19_LOG")"
fi

# 20. Partial gate keys -> die; all gate keys + --manual-approval -> die
T20_PART_ENV="$TMP/rel20_partial.env"; write_manual_env "$T20_PART_ENV"
printf 'GATE_ORG=example-org\nGATE_PROJECT=aidevteam\n' >> "$T20_PART_ENV"
T20_LOG="$TMP/t20.log"; T20_MARK="$TMP/t20.mark"; : > "$T20_LOG"; rm -f "$T20_MARK"
out_part="$(run_release "$T20_LOG" "$T20_MARK" --release-env "$T20_PART_ENV" --approval-ref "$APPROVAL")"; rc_part=$?
out_part_man="$(run_release "$T20_LOG" "$T20_MARK" --release-env "$T20_PART_ENV" --approval-ref "$APPROVAL" --manual-approval)"; rc_part_man=$?

T20_MIX_ENV="$TMP/rel20_mix.env"; write_valid_env "$T20_MIX_ENV"
out_mix="$(run_release "$T20_LOG" "$T20_MARK" --release-env "$T20_MIX_ENV" --approval-ref "$APPROVAL" --manual-approval)"; rc_mix=$?

if [ "$rc_part" -eq 2 ] && grep -qF "partial gate configuration" <<<"$out_part" \
  && [ "$rc_part_man" -eq 2 ] && grep -qF "partial gate configuration" <<<"$out_part_man" \
  && [ "$rc_mix" -eq 2 ] && grep -qF -- "--manual-approval cannot be used" <<<"$out_mix" \
  && [ ! -e "$T20_MARK" ] && [ ! -s "$T20_LOG" ]; then
  ok "Test 20: rejects partial gate keys and refuses mixing --manual-approval with gate keys"
else
  bad "Test 20: partial or mixed mode check failed (rc_part=$rc_part rc_part_man=$rc_part_man rc_mix=$rc_mix)" "$out_part"$'\n'"$out_part_man"$'\n'"$out_mix"
fi

# 21. Malformed gate key values -> die in preflight before running commands
T21_LOG="$TMP/t21.log"; T21_MARK="$TMP/t21.mark"; : > "$T21_LOG"; rm -f "$T21_MARK"

T21_ORG="$TMP/rel21_org.env"; write_valid_env "$T21_ORG"
sed -i 's|^GATE_ORG=.*|GATE_ORG=Bad_Org!|' "$T21_ORG"
out_org="$(run_release "$T21_LOG" "$T21_MARK" --release-env "$T21_ORG" --approval-ref "$APPROVAL")"; rc_org=$?

T21_DIG="$TMP/rel21_dig.env"; write_valid_env "$T21_DIG"
sed -i 's|^MANIFEST_DIGEST=.*|MANIFEST_DIGEST=sha256:nothex|' "$T21_DIG"
out_dig="$(run_release "$T21_LOG" "$T21_MARK" --release-env "$T21_DIG" --approval-ref "$APPROVAL")"; rc_dig=$?

T21_SHA="$TMP/rel21_sha.env"; write_valid_env "$T21_SHA"
sed -i 's|^TARGET_SHA=.*|TARGET_SHA=1234|' "$T21_SHA"
out_sha="$(run_release "$T21_LOG" "$T21_MARK" --release-env "$T21_SHA" --approval-ref "$APPROVAL")"; rc_sha=$?

T21_RUN="$TMP/rel21_run.env"; write_valid_env "$T21_RUN"
sed -i 's|^PIPELINE_RUN_ID=.*|PIPELINE_RUN_ID=run-abc|' "$T21_RUN"
out_run="$(run_release "$T21_LOG" "$T21_MARK" --release-env "$T21_RUN" --approval-ref "$APPROVAL")"; rc_run=$?

if [ "$rc_org" -eq 2 ] && grep -qF "invalid GATE_ORG" <<<"$out_org" \
  && [ "$rc_dig" -eq 2 ] && grep -qF "invalid MANIFEST_DIGEST" <<<"$out_dig" \
  && [ "$rc_sha" -eq 2 ] && grep -qF "invalid TARGET_SHA" <<<"$out_sha" \
  && [ "$rc_run" -eq 2 ] && grep -qF "invalid PIPELINE_RUN_ID" <<<"$out_run" \
  && [ ! -e "$T21_MARK" ] && [ ! -s "$T21_LOG" ]; then
  ok "Test 21: rejects invalid GATE_ORG, MANIFEST_DIGEST, TARGET_SHA, PIPELINE_RUN_ID in preflight"
else
  bad "Test 21: malformed gate key validation failed (rc_org=$rc_org rc_dig=$rc_dig rc_sha=$rc_sha rc_run=$rc_run)" "$out_org"$'\n'"$out_dig"$'\n'"$out_sha"$'\n'"$out_run"
fi

check_ev_perms() {
  local dir="$1"
  if [ "$(uname -o 2>/dev/null || true)" = "Msys" ]; then
    return 0
  fi
  local dmode fmode f
  dmode="$(/usr/bin/stat -c '%a' "$dir")"
  [ "$dmode" = "700" ] || return 1
  for f in "$dir"/*; do
    [ -f "$f" ] || continue
    fmode="$(/usr/bin/stat -c '%a' "$f")"
    [ "$fmode" = "600" ] || return 1
  done
  return 0
}

# 22. Successful real run creates $DEPLOY_DIR/evidence/<UTC>/ with summary.txt, steps.log, result.txt (700/600) and prints path
T22_ENV="$TMP/rel22.env"; write_valid_env "$T22_ENV"
T22_DIR="$TMP/deploy_t22"; mkdir -p "$T22_DIR"
T22_LOG="$TMP/t22.log"; T22_MARK="$TMP/t22.mark"; T22_CNT="$TMP/t22.cnt"; : > "$T22_LOG"; rm -f "$T22_MARK" "$T22_CNT"
out="$(env PATH="$TMP/bin:$PATH" DEPLOY_DIR="$T22_DIR" COMPOSE_PROJECT="aidevteam-t22" FAKE_CALL_LOG="$T22_LOG" FAKE_RAN_MARKER="$T22_MARK" FAKE_MIGRATE_COUNT_FILE="$T22_CNT" bash "$SCRIPT" --release-env "$T22_ENV" --approval-ref "$APPROVAL" </dev/null 2>&1)"; rc=$?
ev_dirs=("$T22_DIR/evidence/"*)
ev_dir="${ev_dirs[0]:-}"
ev_base="$(basename "$ev_dir" 2>/dev/null || true)"
if [ "$rc" -eq 0 ] \
  && [ "${#ev_dirs[@]}" -eq 1 ] && [ -d "$ev_dir" ] \
  && [[ "$ev_base" =~ ^[0-9]{8}T[0-9]{6}Z$ ]] \
  && [ -f "$ev_dir/summary.txt" ] && [ -f "$ev_dir/steps.log" ] && [ -f "$ev_dir/result.txt" ] \
  && grep -qx "result=OK" "$ev_dir/result.txt" \
  && grep -qF -- "--- RELEASE SUMMARY" "$ev_dir/summary.txt" \
  && grep -qF "Evidence saved: $ev_dir" <<<"$out" \
  && check_ev_perms "$ev_dir"; then
  ok "Test 22: real run creates UTC evidence dir with summary.txt, steps.log, result.txt (700/600)"
else
  bad "Test 22: evidence dir check failed (rc=$rc ev_dir=$ev_dir)" "$out"
fi

# 23. Failures at gate, backup, migrate, deploy, smoke all leave result.txt with exact code + steps.log
run_ev_fail() {
  local tag="$1" env_file="$2" extra_env_key="$3" extra_env_val="$4" expected_res="$5"
  local ddir="$TMP/deploy_${tag}"
  mkdir -p "$ddir"
  local lfile="$TMP/${tag}.log" mfile="$TMP/${tag}.mark" cfile="$TMP/${tag}.cnt"
  : > "$lfile"; rm -f "$mfile" "$cfile"
  local out rc
  out="$(env PATH="$TMP/bin:$PATH" DEPLOY_DIR="$ddir" COMPOSE_PROJECT="aidevteam-${tag}" FAKE_CALL_LOG="$lfile" FAKE_RAN_MARKER="$mfile" FAKE_MIGRATE_COUNT_FILE="$cfile" "$extra_env_key=$extra_env_val" bash "$SCRIPT" --release-env "$env_file" --approval-ref "$APPROVAL" </dev/null 2>&1)"; rc=$?
  local dirs=("$ddir/evidence/"*)
  local ed="${dirs[0]:-}"
  if [ "$rc" -ne 0 ] && [ -d "$ed" ] && [ -f "$ed/result.txt" ] && [ -f "$ed/steps.log" ] \
    && grep -qx "result=$expected_res" "$ed/result.txt" \
    && check_ev_perms "$ed"; then
    return 0
  fi
  echo "tag=$tag rc=$rc ed=$ed result=$(cat "$ed/result.txt" 2>/dev/null || echo missing)"
  return 1
}

T23_ENV="$TMP/rel23.env"; write_valid_env "$T23_ENV"
f23=""
f23+="$(run_ev_fail "t23_gate" "$T23_ENV" "FAKE_GATE_RC" "1" "GATE_FAILED" || true)"
f23+="$(run_ev_fail "t23_bak" "$T23_ENV" "FAKE_BACKUP_RC" "2" "BACKUP_FAILED" || true)"
f23+="$(run_ev_fail "t23_mig" "$T23_ENV" "FAKE_MIGRATE_UP_RC" "1" "MIGRATE_FAILED" || true)"
f23+="$(run_ev_fail "t23_dep" "$T23_ENV" "FAKE_DEPLOY_RC" "1" "DEPLOY_FAILED" || true)"
f23+="$(run_ev_fail "t23_smk" "$T23_ENV" "FAKE_SMOKE_RC" "1" "SMOKE_FAILED" || true)"
if [ -z "$f23" ]; then
  ok "Test 23: gate, backup, migrate, deploy, and smoke failures record exact result.txt and steps.log"
else
  bad "Test 23: failure evidence check failed" "$f23"
fi

# 24. Sensitive KEY=VALUE lines (e.g. SMTP_PASSWORD=x) are filtered from steps.log and app.env is never leaked
T24_ENV="$TMP/rel24.env"; write_valid_env "$T24_ENV"
T24_DIR="$TMP/deploy_t24"; mkdir -p "$T24_DIR"
T24_LOG="$TMP/t24.log"; T24_MARK="$TMP/t24.mark"; T24_CNT="$TMP/t24.cnt"; : > "$T24_LOG"; rm -f "$T24_MARK" "$T24_CNT"
FAKE_SENSITIVE_LINE="$(printf '%s_%s=%s' 'SMTP' 'PASSWORD' 'x')"
out="$(env PATH="$TMP/bin:$PATH" DEPLOY_DIR="$T24_DIR" COMPOSE_PROJECT="aidevteam-t24" FAKE_CALL_LOG="$T24_LOG" FAKE_RAN_MARKER="$T24_MARK" FAKE_MIGRATE_COUNT_FILE="$T24_CNT" FAKE_BACKUP_EXTRA_LINE="$FAKE_SENSITIVE_LINE" bash "$SCRIPT" --release-env "$T24_ENV" --approval-ref "$APPROVAL" </dev/null 2>&1)"; rc=$?
t24_dirs=("$T24_DIR/evidence/"*)
t24_ev="${t24_dirs[0]:-}"
if [ "$rc" -eq 0 ] && [ -f "$t24_ev/steps.log" ] \
  && grep -qF "Backup OK:" "$t24_ev/steps.log" \
  && ! grep -qF "$FAKE_SENSITIVE_LINE" "$t24_ev/steps.log" \
  && ! grep -qF "$APP_ENV_MARKER" "$t24_ev/steps.log" \
  && ! grep -qF "$APP_ENV_MARKER" "$t24_ev/summary.txt"; then
  ok "Test 24: sensitive KEY=VALUE lines and app.env marker never appear in evidence files"
else
  bad "Test 24: secret filtering check failed (rc=$rc)" "$(cat "$t24_ev/steps.log" 2>/dev/null || true)"
fi

# 25. --dry-run never creates evidence directory
T25_ENV="$TMP/rel25.env"; write_valid_env "$T25_ENV"
T25_DIR="$TMP/deploy_t25"; mkdir -p "$T25_DIR"
T25_LOG="$TMP/t25.log"; T25_MARK="$TMP/t25.mark"; : > "$T25_LOG"; rm -f "$T25_MARK"
out="$(env PATH="$TMP/bin:$PATH" DEPLOY_DIR="$T25_DIR" COMPOSE_PROJECT="aidevteam-t25" FAKE_CALL_LOG="$T25_LOG" FAKE_RAN_MARKER="$T25_MARK" bash "$SCRIPT" --release-env "$T25_ENV" --approval-ref "$APPROVAL" --dry-run </dev/null 2>&1)"; rc=$?
if [ "$rc" -eq 0 ] && [ ! -e "$T25_DIR/evidence" ]; then
  ok "Test 25: --dry-run does not create evidence directory"
else
  bad "Test 25: --dry-run created evidence directory (rc=$rc)" "$out"
fi

# 26. New feature flags (SUPPORT_GATEWAY_ENABLED, SUPPORT_RETENTION_ENABLED, WORKER_API_ENABLED, WORKER_API_CODING_ENABLED, WORKER_API_PUBLISH_ENABLED, CODING_RUNNER_ENABLED, CODING_RUNNER_REPO_SYNC_ENABLED, CODING_RUNNER_PUBLISH_ENABLED, NOTIFICATION_EMAIL_ENABLED, NOTIFICATION_RULES_ENABLED, SDK_AGENT_ENABLED, GEMINI_CODING_ENABLED, SUPPORT_EVIDENCE_CONNECTORS_ENABLED, WORKER_INSTANCE_RETENTION_ENABLED, DOCS_DRAFT_ENABLED, AUDIT_SEAL_ENABLED) trigger confirmation/non-TTY stop
T26_ENV="$TMP/rel26.env"; write_valid_env "$T26_ENV"
f26=""
for new_flag in SUPPORT_GATEWAY_ENABLED SUPPORT_RETENTION_ENABLED WORKER_API_ENABLED WORKER_API_CODING_ENABLED WORKER_API_PUBLISH_ENABLED SUPPORT_ANSWER_ENABLED CODING_RUNNER_ENABLED CODING_RUNNER_REPO_SYNC_ENABLED CODING_RUNNER_PUBLISH_ENABLED NOTIFICATION_EMAIL_ENABLED NOTIFICATION_RULES_ENABLED SDK_AGENT_ENABLED GEMINI_CODING_ENABLED SUPPORT_EVIDENCE_CONNECTORS_ENABLED WORKER_INSTANCE_RETENTION_ENABLED DOCS_DRAFT_ENABLED AUDIT_SEAL_ENABLED; do
  T26_LOG="$TMP/t26_${new_flag}.log"; T26_MARK="$TMP/t26_${new_flag}.mark"; : > "$T26_LOG"; rm -f "$T26_MARK"
  out26="$(FAKE_ENABLED_FLAGS="$new_flag" run_release "$T26_LOG" "$T26_MARK" --release-env "$T26_ENV" --approval-ref "$APPROVAL")"; rc26=$?
  if [ "$rc26" -ne 2 ] \
    || ! grep -qF "Feature flags checked: " <<<"$out26" \
    || ! grep -qF "$new_flag" <<<"$(grep -F "Feature flags checked: " <<<"$out26")" \
    || ! grep -qF "Enabled feature flags: $new_flag" <<<"$out26" \
    || ! grep -qF "stdin is not a TTY" <<<"$out26" \
    || grep -q "^backup.sh" "$T26_LOG" \
    || grep -q "^deploy.sh" "$T26_LOG"; then
    f26+="flag=$new_flag rc=$rc26 "
  fi
done
if [ -z "$f26" ]; then
  ok "Test 26: new feature flags (SUPPORT_GATEWAY_ENABLED, SUPPORT_RETENTION_ENABLED, WORKER_API_ENABLED, WORKER_API_CODING_ENABLED, WORKER_API_PUBLISH_ENABLED, CODING_RUNNER_ENABLED, CODING_RUNNER_REPO_SYNC_ENABLED, CODING_RUNNER_PUBLISH_ENABLED, NOTIFICATION_EMAIL_ENABLED, NOTIFICATION_RULES_ENABLED, SDK_AGENT_ENABLED, GEMINI_CODING_ENABLED, SUPPORT_EVIDENCE_CONNECTORS_ENABLED, WORKER_INSTANCE_RETENTION_ENABLED, DOCS_DRAFT_ENABLED, AUDIT_SEAL_ENABLED) stop on non-TTY before backup"
else
  bad "Test 26: new feature flag check failed ($f26)"
fi

write_manifest() {
  local target="$1" ver="$2" sha="$3" api_ref="$4" web_ref="$5"
  cat > "$target" <<EOF
{
  "manifest_version": 1,
  "project_slug": "aidevteam",
  "release_version": "$ver",
  "kind": "release_train",
  "target_sha": "$sha",
  "images": [
    {
      "name": "api",
      "ref": "$api_ref"
    },
    {
      "name": "web",
      "ref": "$web_ref"
    }
  ]
}
EOF
}

MAN_VER="0.8.0"
MAN_SHA="0123456789abcdef0123456789abcdef01234567"
D3="sha256:$(printf 'e%.0s' {1..64})"
D4="sha256:$(printf 'f%.0s' {1..64})"
API_OTHER="ghcr.io/example-org/aidevteam-api@$D3"
WEB_OTHER="ghcr.io/example-org/aidevteam-web@$D4"

# 27. --manifest matching images passes preflight in --dry-run (manual and gate), prints release_version & target_sha, no warning
T27_ENV="$TMP/rel27.env"; write_manual_env "$T27_ENV"
T27_MAN="$TMP/man27.json"; write_manifest "$T27_MAN" "$MAN_VER" "$MAN_SHA" "$API" "$WEB"
T27_LOG="$TMP/t27.log"; T27_MARK="$TMP/t27.mark"; : > "$T27_LOG"; rm -f "$T27_MARK"
out="$(run_release "$T27_LOG" "$T27_MARK" --release-env "$T27_ENV" --approval-ref "$APPROVAL" --manual-approval --manifest "$T27_MAN" --dry-run)"; rc=$?
if [ "$rc" -eq 0 ] \
  && grep -qF "$MAN_VER" <<<"$out" \
  && grep -qF "$MAN_SHA" <<<"$out" \
  && grep -qF "manifest_version: $MAN_VER" <<<"$out" \
  && grep -qF "manifest_target_sha: $MAN_SHA" <<<"$out" \
  && ! grep -qF "WARNING: --manifest not given" <<<"$out" \
  && grep -qE "^deploy\.sh .*--dry-run" "$T27_LOG"; then
  ok "Test 27: --manifest matching images passes preflight in --dry-run and prints version & target_sha"
else
  bad "Test 27: --manifest dry-run failed (rc=$rc)" "$out"$'\n'"LOG:"$'\n'"$(cat "$T27_LOG")"
fi

# 28. --manifest with mismatched api image exits non-zero, prints both refs and 'do not match manifest', runs no backup/deploy
T28_ENV="$TMP/rel28.env"; write_manual_env "$T28_ENV"
T28_MAN="$TMP/man28.json"; write_manifest "$T28_MAN" "$MAN_VER" "$MAN_SHA" "$API_OTHER" "$WEB"
T28_LOG="$TMP/t28.log"; T28_MARK="$TMP/t28.mark"; : > "$T28_LOG"; rm -f "$T28_MARK"
out="$(run_release "$T28_LOG" "$T28_MARK" --release-env "$T28_ENV" --approval-ref "$APPROVAL" --manual-approval --manifest "$T28_MAN")"; rc=$?
if [ "$rc" -ne 0 ] \
  && grep -qF "do not match manifest" <<<"$out" \
  && grep -qF "$API" <<<"$out" \
  && grep -qF "$API_OTHER" <<<"$out" \
  && [ ! -e "$T28_MARK" ] && [ ! -s "$T28_LOG" ]; then
  ok "Test 28: --manifest api image mismatch stops in preflight without calling backup/deploy"
else
  bad "Test 28: --manifest api mismatch was not rejected properly (rc=$rc)" "$out"$'\n'"LOG:"$'\n'"$(cat "$T28_LOG")"
fi

# 29. --manifest with mismatched web image exits non-zero, prints both refs and 'do not match manifest', runs no backup/deploy
T29_ENV="$TMP/rel29.env"; write_manual_env "$T29_ENV"
T29_MAN="$TMP/man29.json"; write_manifest "$T29_MAN" "$MAN_VER" "$MAN_SHA" "$API" "$WEB_OTHER"
T29_LOG="$TMP/t29.log"; T29_MARK="$TMP/t29.mark"; : > "$T29_LOG"; rm -f "$T29_MARK"
out="$(run_release "$T29_LOG" "$T29_MARK" --release-env "$T29_ENV" --approval-ref "$APPROVAL" --manual-approval --manifest "$T29_MAN")"; rc=$?
if [ "$rc" -ne 0 ] \
  && grep -qF "do not match manifest" <<<"$out" \
  && grep -qF "$WEB" <<<"$out" \
  && grep -qF "$WEB_OTHER" <<<"$out" \
  && [ ! -e "$T29_MARK" ] && [ ! -s "$T29_LOG" ]; then
  ok "Test 29: --manifest web image mismatch stops in preflight without calling backup/deploy"
else
  bad "Test 29: --manifest web mismatch was not rejected properly (rc=$rc)" "$out"$'\n'"LOG:"$'\n'"$(cat "$T29_LOG")"
fi

# 30. Missing or malformed JSON manifest exits non-zero without running commands
T30_ENV="$TMP/rel30.env"; write_manual_env "$T30_ENV"
T30_BAD="$TMP/man30_bad.json"; printf '{bad json' > "$T30_BAD"
T30_MISSING_IMG="$TMP/man30_no_web.json"
cat > "$T30_MISSING_IMG" <<EOF
{"release_version":"$MAN_VER","target_sha":"$MAN_SHA","images":[{"name":"api","ref":"$API"}]}
EOF
T30_LOG="$TMP/t30.log"; T30_MARK="$TMP/t30.mark"; : > "$T30_LOG"; rm -f "$T30_MARK"
out_nofile="$(run_release "$T30_LOG" "$T30_MARK" --release-env "$T30_ENV" --approval-ref "$APPROVAL" --manual-approval --manifest "$TMP/does_not_exist.json")"; rc_nofile=$?
out_badjson="$(run_release "$T30_LOG" "$T30_MARK" --release-env "$T30_ENV" --approval-ref "$APPROVAL" --manual-approval --manifest "$T30_BAD")"; rc_badjson=$?
out_noimg="$(run_release "$T30_LOG" "$T30_MARK" --release-env "$T30_ENV" --approval-ref "$APPROVAL" --manual-approval --manifest "$T30_MISSING_IMG")"; rc_noimg=$?
if [ "$rc_nofile" -ne 0 ] && grep -qF "manifest file not found" <<<"$out_nofile" \
  && [ "$rc_badjson" -ne 0 ] && grep -qF "invalid manifest JSON" <<<"$out_badjson" \
  && [ "$rc_noimg" -ne 0 ] && grep -qF "images must contain both api and web" <<<"$out_noimg" \
  && [ ! -e "$T30_MARK" ] && [ ! -s "$T30_LOG" ]; then
  ok "Test 30: rejects missing, malformed JSON, or incomplete manifest without running commands"
else
  bad "Test 30: invalid manifest check failed (rc_nofile=$rc_nofile rc_badjson=$rc_badjson rc_noimg=$rc_noimg)" "$out_nofile"$'\n'"$out_badjson"$'\n'"$out_noimg"
fi

# 31. --manual-approval without --manifest prints warning and continues as before
T31_ENV="$TMP/rel31.env"; write_manual_env "$T31_ENV"
T31_LOG="$TMP/t31.log"; T31_MARK="$TMP/t31.mark"; T31_CNT="$TMP/t31.cnt"; : > "$T31_LOG"; rm -f "$T31_MARK" "$T31_CNT"
out="$(FAKE_MIGRATE_COUNT_FILE="$T31_CNT" run_release "$T31_LOG" "$T31_MARK" --release-env "$T31_ENV" --approval-ref "$APPROVAL" --manual-approval)"; rc=$?
if [ "$rc" -eq 0 ] \
  && grep -qF "WARNING: --manifest not given" <<<"$out" \
  && grep -qF "gate: manual" <<<"$out" \
  && grep -q "^deploy.sh " "$T31_LOG"; then
  ok "Test 31: --manual-approval without --manifest prints warning and succeeds"
else
  bad "Test 31: --manual-approval without --manifest failed (rc=$rc)" "$out"
fi

# 32. Full run with --manifest (both manual and gate mode) includes manifest_version and manifest_target_sha in RELEASE SUMMARY
T32_MAN="$TMP/man32.json"; write_manifest "$T32_MAN" "$MAN_VER" "$MAN_SHA" "$API" "$WEB"
T32A_ENV="$TMP/rel32a.env"; write_manual_env "$T32A_ENV"
T32A_LOG="$TMP/t32a.log"; T32A_MARK="$TMP/t32a.mark"; T32A_CNT="$TMP/t32a.cnt"; : > "$T32A_LOG"; rm -f "$T32A_MARK" "$T32A_CNT"
out_man="$(FAKE_MIGRATE_COUNT_FILE="$T32A_CNT" run_release "$T32A_LOG" "$T32A_MARK" --release-env "$T32A_ENV" --approval-ref "$APPROVAL" --manual-approval --manifest "$T32_MAN")"; rc_man=$?

T32B_ENV="$TMP/rel32b.env"; write_valid_env "$T32B_ENV"
T32B_LOG="$TMP/t32b.log"; T32B_MARK="$TMP/t32b.mark"; T32B_CNT="$TMP/t32b.cnt"; : > "$T32B_LOG"; rm -f "$T32B_MARK" "$T32B_CNT"
out_gate="$(FAKE_MIGRATE_COUNT_FILE="$T32B_CNT" run_release "$T32B_LOG" "$T32B_MARK" --release-env "$T32B_ENV" --approval-ref "$APPROVAL" --manifest "$T32_MAN")"; rc_gate=$?

if [ "$rc_man" -eq 0 ] && [ "$rc_gate" -eq 0 ] \
  && grep -qF "manifest_version: $MAN_VER" <<<"$out_man" \
  && grep -qF "manifest_target_sha: $MAN_SHA" <<<"$out_man" \
  && ! grep -qF "WARNING: --manifest not given" <<<"$out_man" \
  && grep -qF "manifest_version: $MAN_VER" <<<"$out_gate" \
  && grep -qF "manifest_target_sha: $MAN_SHA" <<<"$out_gate" \
  && grep -q "admin-cli.js release gate" "$T32B_LOG"; then
  ok "Test 32: RELEASE SUMMARY includes manifest_version and manifest_target_sha in both manual and gate modes"
else
  bad "Test 32: RELEASE SUMMARY manifest fields failed (rc_man=$rc_man rc_gate=$rc_gate)" "$out_man"$'\n'"---"$'\n'"$out_gate"
fi

# 33. A failed recording never fails the release: exit 0, loud warning, exact retry command, no rollback
t33=""
for scenario in "1|deployment=refused reasons=superseded" "3|deployment=error db down" "1|admin failed: usage: admin-cli.js org create" "0|unexpected output"; do
  T33_ENV="$TMP/rel33.env"; write_valid_env "$T33_ENV"
  T33_LOG="$TMP/t33.log"; T33_CNT="$TMP/t33.cnt"; : > "$T33_LOG"; rm -f "$T33_CNT"
  out="$(FAKE_RECORD_RC="${scenario%%|*}" FAKE_RECORD_OUT="${scenario#*|}" FAKE_MIGRATE_COUNT_FILE="$T33_CNT" run_release "$T33_LOG" "$TMP/t33.mark" --release-env "$T33_ENV" --approval-ref "$APPROVAL")"; rc=$?
  ev="$(sed -n "s/^Evidence saved: //p" <<<"$out")"
  retry="$(grep -F "release deployment record" "$T33_LOG")"
  if [ "$rc" -ne 0 ] \
    || ! grep -qF "WARNING: DEPLOYMENT RECORD NOT WRITTEN (exit=${scenario%%|*})" <<<"$out" \
    || ! grep -qF "DO NOT roll back" <<<"$out" \
    || [ -z "$retry" ] || ! grep -qF "$retry" <<<"$out" \
    || ! grep -qF "deployment_record: FAILED (exit=${scenario%%|*})" "$ev/summary.txt" \
    || ! grep -qxF "result=OK" "$ev/result.txt" \
    || grep -q -- "--rollback" "$T33_LOG"; then
    t33+="[$scenario rc=$rc] $out"$'\n'
  fi
done
if [ -z "$t33" ]; then
  ok "Test 33: a failed recording keeps exit 0, warns, prints the exact retry command and shows in the summary"
else
  bad "Test 33: recording failure handling is wrong" "$t33"
fi

# 34. Nothing is recorded when deploy or smoke failed, in manual mode, or in --dry-run
t34=""
T34_ENV="$TMP/rel34.env"; write_valid_env "$T34_ENV"
T34_MAN="$TMP/rel34m.env"; write_manual_env "$T34_MAN"
T34_LOG="$TMP/t34.log"; T34_CNT="$TMP/t34.cnt"
fresh34() { : > "$T34_LOG"; rm -f "$T34_CNT"; }
fresh34; FAKE_DEPLOY_RC=1 FAKE_MIGRATE_COUNT_FILE="$T34_CNT" run_release "$T34_LOG" "$TMP/t34.mark" --release-env "$T34_ENV" --approval-ref "$APPROVAL" >/dev/null && t34+="deploy failure exited 0;"
grep -q "^deploy.sh" "$T34_LOG" || t34+="deploy not reached;"
grep -q "deployment record" "$T34_LOG" && t34+="recorded after a failed deploy;"
fresh34; FAKE_SMOKE_RC=1 FAKE_MIGRATE_COUNT_FILE="$T34_CNT" run_release "$T34_LOG" "$TMP/t34.mark" --release-env "$T34_ENV" --approval-ref "$APPROVAL" >/dev/null && t34+="smoke failure exited 0;"
grep -q "^smoke.sh" "$T34_LOG" || t34+="smoke not reached;"
grep -q "deployment record" "$T34_LOG" && t34+="recorded after a failed smoke;"
fresh34; out="$(FAKE_MIGRATE_COUNT_FILE="$T34_CNT" run_release "$T34_LOG" "$TMP/t34.mark" --release-env "$T34_MAN" --approval-ref "$APPROVAL" --manual-approval)" || t34+="manual mode failed;"
grep -q "deployment record" "$T34_LOG" && t34+="recorded in manual mode;"
grep -qF "deployment NOT recorded" <<<"$out" || t34+="manual mode is silent;"
grep -qF "deployment_record: not recorded (manual approval mode" <<<"$out" || t34+="manual summary line missing;"
fresh34; out="$(run_release "$T34_LOG" "$TMP/t34.mark" --release-env "$T34_ENV" --approval-ref "$APPROVAL" --dry-run)" || t34+="dry-run failed;"
grep -q "deployment record" "$T34_LOG" && t34+="dry-run recorded;"
grep -F "DRY-RUN (not executed):" <<<"$out" | grep -qF "release deployment record" || t34+="dry-run does not print the command;"
if [ -z "$t34" ]; then
  ok "Test 34: no record after a failed deploy or smoke, in manual mode, or in --dry-run"
else
  bad "Test 34: $t34"
fi

# 35. The public smoke outcome is recorded as it happened
t35=""
T35_LOG="$TMP/t35.log"; T35_CNT="$TMP/t35.cnt"
: > "$T35_LOG"; rm -f "$T35_CNT"
FAKE_MIGRATE_COUNT_FILE="$T35_CNT" run_release "$T35_LOG" "$TMP/t35.mark" --release-env "$T34_ENV" --approval-ref "$APPROVAL" --skip-public-smoke >/dev/null
grep -qE "release deployment record .*--public-smoke skipped$" "$T35_LOG" || t35+="skipped not recorded;"
T35_ENV="$TMP/rel35.env"; write_valid_env "$T35_ENV"; sed -i '/^PUBLIC_URL=/d' "$T35_ENV"
: > "$T35_LOG"; rm -f "$T35_CNT"
FAKE_MIGRATE_COUNT_FILE="$T35_CNT" run_release "$T35_LOG" "$TMP/t35.mark" --release-env "$T35_ENV" --approval-ref "$APPROVAL" >/dev/null
grep -qE "release deployment record .*--public-smoke not_configured$" "$T35_LOG" || t35+="not_configured not recorded;"
if [ -z "$t35" ]; then ok "Test 35: public smoke skipped / not configured is recorded as such"; else bad "Test 35: $t35" "$(cat "$T35_LOG")"; fi

echo "---"
echo "passed=$pass failed=$fail"
[ "$fail" -eq 0 ]
