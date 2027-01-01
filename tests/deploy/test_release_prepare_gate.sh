#!/usr/bin/env bash
# Tests for the default gate mode of deploy/release-prepare.sh (REL-GATE-1) with fakes from lib_release_steps.sh.
set -uo pipefail
. "$(dirname "$0")/lib_release_steps.sh"
SCRIPT="$ROOT/deploy/release-prepare.sh"

GATE_APP_FLAGS="GITHUB_WEBHOOK_ENABLED GITHUB_SYNC_ENABLED NOTIFICATION_EMAIL_ENABLED RELEASE_APPROVAL_VERIFY_ENABLED"
ALL_FLAGS="WORKER_API_ENABLED,CLAUDE_MANAGER_ENABLED,${GATE_APP_FLAGS// /,}"
GATE_KEYS='^(GATE_ORG|GATE_PROJECT|MANIFEST_DIGEST|TARGET_SHA|PIPELINE_RUN_ID)='
cp "$ETC/app.env" "$TMP/app.env.orig"; cp "$ETC/release-9.8.env" "$TMP/prev.env.orig"
G_SHA="$(sha256sum "$REPO/docs/releases/9.9/manifest.json" | cut -d' ' -f1)"
G_NOW="$(TZ=Asia/Ho_Chi_Minh "$REAL_DATE" -d '2026-12-20 07:30' +%s)"
reset_gate() {
  reset_vps
  cp "$TMP/app.env.orig" "$ETC/app.env"; for f in $GATE_APP_FLAGS; do echo "$f=true" >> "$ETC/app.env"; done
  cp "$TMP/prev.env.orig" "$ETC/release-9.8.env"; echo "PUBLIC_URL=https://cc.example.com" >> "$ETC/release-9.8.env"
}
run_gate() { MODE="" M_SHA="$G_SHA" FLAGS="${FLAGS:-$ALL_FLAGS}" FAKE_NOW="${FAKE_NOW:-$G_NOW}" run_prepare "$@"; }
no_state() { [ ! -e "$STATE/$VERSION.state" ] && pass "$1: no state written" || fail "$1: state written"; }

# G1. happy path; the previous release-env carried the previous release's gate keys
reset_gate
printf 'GATE_ORG=old-org\nGATE_PROJECT=old\nMANIFEST_DIGEST=sha256:old\nTARGET_SHA=old\nPIPELINE_RUN_ID=1\n' >> "$ETC/release-9.8.env"
out="$(run_gate)"; rc=$?
expect "gate happy path" 0 "$rc" "$out" "OK   A6b project linked" "OK   A6c public smoke" "OK   A7 dry-run" \
  "OK   A8b train 2026-12-20 09:00 carries this manifest" "OK   A8b gate waits only for" "approval mode: gate, public smoke: required"
got="$(grep -E "$GATE_KEYS" "$ETC/release-$VERSION.env" | sort | tr '\n' ' ')"
want="$(printf 'GATE_ORG=conix\nGATE_PROJECT=aidevteam\nMANIFEST_DIGEST=%s\nTARGET_SHA=%s\nPIPELINE_RUN_ID=7001\n' "$DIGEST" "$TARGET_SHA" | sort | tr '\n' ' ')"
[ "$got" = "$want" ] && pass "gate keys come from this manifest, ci run only" || fail "gate keys wrong: $got"
grep -qxF "APPROVAL_MODE=gate" "$STATE/$VERSION.state" && grep -qxF "PUBLIC_SMOKE=required" "$STATE/$VERSION.state" \
  && pass "state has gate mode" || fail "state lacks gate mode"
grep -q "release.sh.*--manual-approval.*--dry-run" "$CALLS" && pass "dry-run in manual mode" || fail "dry-run not in manual mode"
grep -qF "$OLD_API node node_modules/@aidevteam/db/dist/admin-cli.js release train attach conix aidevteam 2026-12-20 $DIGEST 1001 --window 09:00" "$CALLS" \
  && pass "manifest attached with the running image" || fail "manifest not attached with the running image"
grep -qF "$API node node_modules/@aidevteam/db/dist/admin-cli.js release gate conix aidevteam $DIGEST $TARGET_SHA 7001 $API $WEB" "$CALLS" \
  && pass "gate rehearsed with the new image" || fail "gate not rehearsed with the new image"
grep -qF -- "--public-url https://cc.example.com" "$CALLS" && pass "public smoke called" || fail "public smoke not called"

# G2. running step 1 again neither opens a second train nor duplicates keys
: > "$CALLS"
out="$(run_gate)"; rc=$?
expect "gate step 1 is repeatable" 0 "$rc" "$out" "OK   A8b train"
grep -qE "release train (open|attach)" "$CALLS" && fail "second run opened or attached again" || pass "second run reused the train"
[ "$(grep -cE "$GATE_KEYS" "$ETC/release-$VERSION.env")" = 5 ] && pass "5 gate keys after the second run" || fail "gate keys duplicated"
out="$(FAKE_GATE_RC=0 FAKE_GATE_OUT='gate=pass receipt=11111111-1111-4111-8111-111111111111 expires_at=x' run_gate)"; rc=$?
expect "rerun after the approval" 0 "$rc" "$out" "OK   A8b gate already passes"

# G3. each missing flag stops before the train is opened
for f in $GATE_APP_FLAGS; do
  reset_gate; sed -i "/^$f=/d" "$ETC/app.env"
  out="$(FLAGS="$(printf '%s' "$ALL_FLAGS" | tr ',' '\n' | grep -vxF "$f" | paste -sd, -)" run_gate)"; rc=$?
  expect "gate mode without $f stops" 1 "$rc" "$out" "STOP A5 gate mode needs $f=true"
  no_state "$f"
done

# G4. other blockers
reset_gate; out="$(FAKE_LINKED=0 run_gate)"; rc=$?
expect "project without repository stops" 1 "$rc" "$out" "STOP A6b project conix/aidevteam is not linked"
reset_gate; out="$(FAKE_SMOKE_RC=1 run_gate)"; rc=$?
expect "failing public smoke stops" 1 "$rc" "$out" "STOP A6c"; no_state "public smoke"
grep -q "release train open" "$CALLS" && fail "train opened despite failing smoke" || pass "no train opened on failing smoke"
reset_gate; out="$(FAKE_SMOKE_RC=1 run_gate --skip-public-smoke)"; rc=$?
expect "public smoke skipped only on request" 0 "$rc" "$out" "public smoke: skipped"
reset_gate; sed -i '/^PUBLIC_URL=/d' "$ETC/release-9.8.env"; out="$(run_gate)"; rc=$?
expect "missing PUBLIC_URL stops" 1 "$rc" "$out" "STOP A3" "PUBLIC_URL"
reset_gate; out="$(FAKE_NOW=$((G_NOW - 86400)) run_gate)"; rc=$?
expect "step 1 on another day stops" 1 "$rc" "$out" "STOP A1c gate mode: run step 1 on the release day"
reset_gate; out="$(FAKE_OPEN_RC=1 run_gate)"; rc=$?
expect "refused train stops" 1 "$rc" "$out" "STOP A8b cannot open" "train_daily_limit_exceeded"; no_state "refused train"
reset_gate; echo "train=t9 date=2026-12-20 state=manifest_attached manifest=sha256:other window=09:00 opened_by=1 created_at=x" > "$FAKE_TRAIN"
out="$(run_gate)"; rc=$?
expect "train with another manifest stops" 1 "$rc" "$out" "STOP A8b the 2026-12-20 09:00 train does not carry this manifest"

# G5. the rehearsal accepts only 'no approval yet' and 'too early'
for r in image_mismatch "approval:no_approval,policy_version_mismatch" "approval:approver_not_in_policy"; do
  reset_gate; out="$(FAKE_GATE_OUT="gate=refused reasons=$r" run_gate)"; rc=$?
  expect "gate refusing for '$r' stops" 1 "$rc" "$out" "STOP A8b the gate would refuse this release for other reasons"; no_state "$r"
done
reset_gate; out="$(FAKE_GATE_RC=3 FAKE_GATE_OUT='gate=refused reasons=policy_file_missing' run_gate)"; rc=$?
expect "gate policy error stops" 1 "$rc" "$out" "STOP A8b gate check failed (exit 3)"
reset_gate; out="$(FAKE_GATE_RC=1 FAKE_GATE_OUT='relation does not exist' run_gate)"; rc=$?
expect "gate crash stops" 1 "$rc" "$out" "STOP A8b gate check failed (exit 1)"

# G6. node fallback reads the ci run too
if node -e "" >/dev/null 2>&1; then
  reset_gate; hide_python; out="$(run_gate)"; rc=$?
  expect "gate mode with the node fallback" 0 "$rc" "$out" "OK   A8b gate waits only for"
  grep -qxF "PIPELINE_RUN_ID=7001" "$ETC/release-$VERSION.env" && pass "node fallback finds the ci run" || fail "node fallback lost the ci run"
fi

finish
