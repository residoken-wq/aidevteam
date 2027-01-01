#!/usr/bin/env bash
# Tests for deploy/release-run.sh (OPS-15) with fakes from lib_release_steps.sh.
set -uo pipefail
. "$(dirname "$0")/lib_release_steps.sh"
SCRIPT="$ROOT/deploy/release-run.sh"

NB="2026-12-20 14:00"
NB_EPOCH="$(TZ=Asia/Ho_Chi_Minh "$REAL_DATE" -d "$NB" +%s)"
mkdir -p "$SRC/docs/releases/9.9"
cp "$REPO/docs/releases/9.9/manifest.json" "$SRC/docs/releases/9.9/manifest.json"

reset_vps() {
  rm -rf "$OPT/evidence"
  cp "$REPO/deploy/release.sh" "$OPT/release.sh"
  printf 'IMAGE_API=%s\nIMAGE_WEB=x\n' "$OLD_API" > "$OPT/release.env"
  printf 'API_IMAGE=%s\nWEB_IMAGE=%s\n%s\n' "$API" "$WEB" "$PG_LINES" > "$ETC/release-$VERSION.env"
  cat > "$STATE/$VERSION.state" <<EOS
VERSION=$VERSION
MANIFEST_DIGEST=$DIGEST
MANIFEST_FILE=$SRC/docs/releases/9.9/manifest.json
MANIFEST_SHA256=$MANIFEST_SHA
RELEASE_SH_SHA256=$RELEASE_SH_SHA
TARGET_SHA=$TARGET_SHA
API_IMAGE=$API
WEB_IMAGE=$WEB
RELEASE_ENV=$ETC/release-$VERSION.env
EXPECTED_FLAGS=CLAUDE_MANAGER_ENABLED,WORKER_API_ENABLED
EXPECTED_MIGRATION=0048|fake_table
NOT_BEFORE=$NB
REMOTE_WORKERS=1
APPROVAL_MODE=${STATE_MODE:-manual}
PUBLIC_SMOKE=${STATE_SMOKE:-skipped}
PREPARED_AT=2026-12-20T06:00:00Z
EOS
  : > "$CALLS"
}
run_release() { bash "$SCRIPT" --version "$VERSION" --approval-ref "${LINK:-$APPROVAL}" 2>&1; }
export FAKE_MIG='0048|fake_table'

# 1. too early (more than 15 minutes before the window)
reset_vps
out="$(FAKE_NOW=$((NB_EPOCH - 16 * 60)) run_release)"; rc=$?
expect "refuses before window minus 15 minutes" 1 "$rc" "$out" "STOP too early"
grep -q "^release.sh" "$CALLS" && fail "release.sh ran too early" || pass "release.sh not run too early"

# 2. bad approval link
out="$(LINK="https://example.com/pull/1#issuecomment-1" FAKE_NOW=$NB_EPOCH run_release)"; rc=$?
expect "bad approval link rejected" 2 "$rc" "$out" "--approval-ref must be a GitHub PR comment URL"

# 3. happy path (exactly 15 minutes early is allowed)
reset_vps
out="$(FAKE_NOW=$((NB_EPOCH - 15 * 60)) run_release)"; rc=$?
expect "happy path" 0 "$rc" "$out" "OK   D1 running: api notifier web worker" "OK   D1 images are $VERSION" \
  "OK   D1 policy_loaded version=1.0.4" "OK   D1 worker started" "OK   D2 health 200" "OK   D3 support gateway off (404)" \
  "OK   D3 worker-api 401" "OK   D5 0048|fake_table" "OK   D4 1 remote worker(s)" "result=OK" "STEP 3 DONE: $VERSION released"
grep -qF -- "--release-env $ETC/release-$VERSION.env --approval-ref $APPROVAL --manifest $SRC/docs/releases/9.9/manifest.json --manual-approval --skip-public-smoke" "$CALLS" \
  && pass "release.sh called with manual approval + manifest" || fail "release.sh arguments wrong"
grep -q "deploy.sh --rollback" "$CALLS" && fail "rolled back by itself" || pass "no automatic rollback"

# 4. release.sh fails -> collect evidence, stop
reset_vps
out="$(FAKE_RELEASE_RC=6 FAKE_NOW=$NB_EPOCH run_release)"; rc=$?
expect "release.sh failure stops" 1 "$rc" "$out" "STOP C1 release.sh exit 6"
grep -q "^collect-evidence.sh" "$CALLS" && pass "evidence collected on failure" || fail "evidence not collected on failure"

# 4b. an open transaction would block the migrations and all writes behind them
reset_vps
out="$(FAKE_LONG_TX=1 FAKE_NOW=$NB_EPOCH run_release)"; rc=$?
expect "long transaction stops" 1 "$rc" "$out" "STOP C0 1 transaction(s) open" "Nothing was changed"
grep -q "^release.sh" "$CALLS" && fail "release.sh ran with a long transaction open" || pass "release.sh not run with a long transaction open"
reset_vps
out="$(FAKE_LONG_TX=oops FAKE_NOW=$NB_EPOCH run_release)"; rc=$?
expect "unreadable pg_stat_activity stops" 1 "$rc" "$out" "STOP C0 unexpected"

# 5. post-deploy failures are counted, no rollback
reset_vps
out="$(FAKE_RUNNING="api notifier web" FAKE_WAPI=404 FAKE_NOW=$NB_EPOCH run_release)"; rc=$?
expect "post-check failures counted" 1 "$rc" "$out" "FAIL D1 running" "FAIL D3 worker-api 404 (expected 401)" "STEP 3 DONE WITH 2 FAILED CHECK(S)"
grep -q "deploy.sh --rollback" "$CALLS" && fail "rolled back by itself after failed checks" || pass "no automatic rollback after failed checks"

# 6. wrong migration + no heartbeat
reset_vps
out="$(FAKE_MIG='0047|fake_first' FAKE_HB=0 FAKE_NOW=$NB_EPOCH run_release)"; rc=$?
expect "migration and heartbeat failures" 1 "$rc" "$out" "FAIL D5 migration '0047|fake_first'" "FAIL D4 no remote worker heartbeat"

# 7. manifest changed after step 1
reset_vps
echo " " >> "$SRC/docs/releases/9.9/manifest.json"
out="$(FAKE_NOW=$NB_EPOCH run_release)"; rc=$?
expect "changed manifest stops" 1 "$rc" "$out" "changed since step 1"
cp "$REPO/docs/releases/9.9/manifest.json" "$SRC/docs/releases/9.9/manifest.json"

# 8. release.sh changed after step 1
reset_vps
echo "# tampered" >> "$OPT/release.sh"
out="$(FAKE_NOW=$NB_EPOCH run_release)"; rc=$?
expect "changed release.sh stops" 1 "$rc" "$out" "release.sh changed since step 1"

# 9. missing state / injected key
rm -f "$STATE/$VERSION.state"
out="$(FAKE_NOW=$NB_EPOCH run_release)"; rc=$?
expect "missing state stops" 1 "$rc" "$out" "run release-prepare.sh first"
reset_vps
echo 'PATH=/evil' >> "$STATE/$VERSION.state"
out="$(FAKE_NOW=$NB_EPOCH run_release)"; rc=$?
expect "unknown state key stops" 1 "$rc" "$out" "unknown key in state file: PATH"

# 10. worker api disabled -> expects 404; no remote workers -> no heartbeat wait
reset_vps
sed -i 's/^EXPECTED_FLAGS=.*/EXPECTED_FLAGS=CLAUDE_MANAGER_ENABLED/; s/^REMOTE_WORKERS=.*/REMOTE_WORKERS=0/' "$STATE/$VERSION.state"
out="$(FAKE_WAPI=404 FAKE_NOW=$NB_EPOCH run_release)"; rc=$?
expect "worker api off expects 404" 0 "$rc" "$out" "OK   D3 worker-api 404"
printf '%s\n' "$out" | grep -q "== D4" && fail "waited for heartbeat with no remote worker" || pass "no heartbeat wait without remote workers"

# 11. refuses root
out="$(FAKE_UID=0 FAKE_NOW=$NB_EPOCH run_release)"; rc=$?
expect "refuses to run as root" 1 "$rc" "$out" "not with sudo"

# 12. field finding: psql as root with PG* from the release-env and -w
reset_vps
out="$(FAKE_NOW=$NB_EPOCH run_release)"; rc=$?
expect "psql via release-env" 0 "$rc" "$out" "OK   D5 0048|fake_table"
grep -qxF "psql PGHOST=192.168.250.40 PGUSER=aidevteam PGDATABASE=aidevteam PGPASSFILE=/etc/aidevteam/fake.pgpass -w" "$CALLS" \
  && pass "psql gets PG* from release-env and -w" || fail "psql not called with release-env PG* and -w"
reset_vps
printf 'API_IMAGE=%s\nWEB_IMAGE=%s\n' "$API" "$WEB" > "$ETC/release-$VERSION.env"
out="$(FAKE_NOW=$NB_EPOCH run_release)"; rc=$?
expect "release-env without PG keys stops" 1 "$rc" "$out" "needs valid PGHOST"
grep -q "^release.sh" "$CALLS" && fail "released without PG settings" || pass "release.sh not run without PG settings"

# 13. OPS-16 D1: > 200 lines of api logs with policy_loaded at the start -> D1 OK (reads from container start, no --tail=200)
reset_vps
long_api_log="2026-12-20T07:00:01Z [PolicyService] policy_loaded version=1.0.4"
for i in $(seq 1 250); do
  long_api_log+=$'\n'"2026-12-20T07:00:02Z [http] GET /health/ready 200 line=$i"
done
out="$(FAKE_API_LOG="$long_api_log" FAKE_NOW=$NB_EPOCH run_release)"; rc=$?
expect "D1 >200 lines api log with policy_loaded at top passes" 0 "$rc" "$out" "OK   D1 policy_loaded version=1.0.4" "STEP 3 DONE: $VERSION released"
grep -qF -- "docker inspect -f {{.State.StartedAt}} fake-api-cid-123" "$CALLS" \
  && pass "D1 inspects only .State.StartedAt of current api container" || fail "D1 did not inspect .State.StartedAt"
grep -qE -- "logs --since 2026-12-20T07:00:00\.123456789Z api$" "$CALLS" \
  && pass "D1 reads api logs with --since StartedAt and no --tail limit" || fail "D1 did not call logs --since StartedAt api"

# 14. OPS-16 D1: api log without policy_loaded -> D1 FAIL
reset_vps
out="$(FAKE_API_LOG=$'listening on 3001\nhealth ok' FAKE_NOW=$NB_EPOCH run_release)"; rc=$?
expect "D1 missing policy_loaded fails" 1 "$rc" "$out" "FAIL D1 no policy_loaded line in api log"

# 15. OPS-16 D1: old log before StartedAt has policy_loaded, current start does not -> D1 FAIL
reset_vps
out="$(FAKE_API_OLD_LOG="policy_loaded version=1.0.2" FAKE_API_LOG="listening on 3001" FAKE_NOW=$NB_EPOCH run_release)"; rc=$?
expect "D1 ignores policy_loaded from before StartedAt" 1 "$rc" "$out" "FAIL D1 no policy_loaded line in api log"

# ---------- REL-GATE-1: gate mode ----------
reset_gate() {
  STATE_MODE=gate STATE_SMOKE=required reset_vps
  printf 'GATE_ORG=conix\nGATE_PROJECT=aidevteam\nMANIFEST_DIGEST=%s\nTARGET_SHA=%s\nPIPELINE_RUN_ID=7001\n' "$DIGEST" "$TARGET_SHA" >> "$ETC/release-$VERSION.env"
}
not_released() { grep -q "^release.sh" "$CALLS" && fail "$1: release.sh ran" || pass "$1: release.sh not run"; }

# 16. happy path
reset_gate
out="$(FAKE_NOW=$NB_EPOCH run_release)"; rc=$?
expect "gate mode releases" 0 "$rc" "$out" "OK   C0b receipt recorded for comment 1001" "OK   C2 gate passed" "OK   C2 deployment recorded" "STEP 3 DONE: $VERSION released"
grep "^release.sh" "$CALLS" | grep -qE -- "--manual-approval|--skip-public-smoke" && fail "gate mode passed an opt-out to release.sh" || pass "gate mode passes no opt-out"
grep -qF "source_comment_id = 1001 AND environment = 'production' AND decision = 'approved' AND release_manifest_digest = '$DIGEST'" "$CALLS" \
  && pass "receipt tied to the comment and the digest" || fail "receipt query is not tied to comment and digest"

# 17. no receipt, or the app rejected the comment: nothing changes
reset_gate
out="$(FAKE_RECEIPTS=0 FAKE_NOW=$NB_EPOCH run_release)"; rc=$?
expect "no receipt stops" 1 "$rc" "$out" "STOP C0b no receipt for comment 1001 (verification: comment not received)"; not_released "no receipt"
reset_gate
out="$(FAKE_RECEIPTS=0 FAKE_VERIFICATION=rejected:comment_edited FAKE_NOW=$NB_EPOCH run_release)"; rc=$?
expect "rejected comment stops" 1 "$rc" "$out" "STOP C0b the app did not accept comment 1001 (rejected:comment_edited)"; not_released "rejected comment"

# 18. deployment record not written: reported, never rolled back or released again
reset_gate
out="$(FAKE_RECORD='FAILED (exit=3)' FAKE_NOW=$NB_EPOCH run_release)"; rc=$?
expect "missing deployment record reported" 1 "$rc" "$out" "FAIL C2 deployment record not written" "WITH 1 FAILED CHECK(S)"
[ "$(grep -c "^release.sh" "$CALLS")" = 1 ] && ! grep -q -- "--rollback" "$CALLS" && pass "released once, no rollback" || fail "released again or rolled back"

# 19. state written by an older release-prepare.sh, or with an unknown mode
reset_gate; sed -i '/^APPROVAL_MODE=/d' "$STATE/$VERSION.state"
out="$(FAKE_NOW=$NB_EPOCH run_release)"; rc=$?
expect "state without approval mode stops" 1 "$rc" "$out" "STOP missing APPROVAL_MODE in state file: rerun release-prepare.sh"; not_released "old state"
reset_gate; sed -i 's/^APPROVAL_MODE=.*/APPROVAL_MODE=none/' "$STATE/$VERSION.state"
out="$(FAKE_NOW=$NB_EPOCH run_release)"; rc=$?
expect "unknown approval mode stops" 1 "$rc" "$out" "STOP invalid APPROVAL_MODE"; not_released "unknown mode"

finish
