#!/usr/bin/env bash
# Tests for deploy/release-prepare.sh (OPS-15) with fakes from lib_release_steps.sh.
set -uo pipefail
. "$(dirname "$0")/lib_release_steps.sh"
SCRIPT="$ROOT/deploy/release-prepare.sh"

reset_vps() {
  rm -rf "$STATE"/* "$ETC/release-$VERSION.env" "$OPT"/*.before-* "$OPT/evidence" "$OPT/release-run.sh"
  printf '#!/usr/bin/env bash\necho old release.sh\n' > "$OPT/release.sh"
  for f in deploy.sh smoke.sh backup.sh restore.sh collect-evidence.sh compose.yaml; do cp "$REPO/deploy/$f" "$OPT/$f"; done
  cp "$ROOT/policies/approval-policy.yaml" "$REPO/policies/approval-policy.yaml"
  cp "$ROOT/deploy/release-run.sh" "$REPO/deploy/release-run.sh"
  : > "$CALLS"
}
run_prepare() {
  bash "$SCRIPT" --manifest-path docs/releases/9.9/manifest.json --manifest-sha256 "${M_SHA:-$MANIFEST_SHA}" \
    --release-sh-sha256 "$RELEASE_SH_SHA" --manifest-digest "$DIGEST" \
    --expected-flags "${FLAGS:-WORKER_API_ENABLED,CLAUDE_MANAGER_ENABLED}" --prev-env "$ETC/release-9.8.env" \
    --not-before "${NB:-2026-12-20 09:00}" --github-user-id 1001 "$@" 2>&1
}

# 1. happy path
reset_vps
out="$(run_prepare)"; rc=$?
expect "happy path" 0 "$rc" "$out" "OK   A1 checksums" "OK   A5 CLAUDE_MANAGER_ENABLED,WORKER_API_ENABLED" \
  "expected after release 0048|fake_table" "OK   A7 dry-run" "/approve-production $DIGEST"
st="$(cat "$STATE/$VERSION.state" 2>/dev/null)"
for line in "VERSION=$VERSION" "MANIFEST_DIGEST=$DIGEST" "API_IMAGE=$API" "WEB_IMAGE=$WEB" "EXPECTED_MIGRATION=0048|fake_table" \
  "EXPECTED_FLAGS=CLAUDE_MANAGER_ENABLED,WORKER_API_ENABLED" "NOT_BEFORE=2026-12-20 09:00" "REMOTE_WORKERS=1" "RELEASE_SH_SHA256=$RELEASE_SH_SHA"; do
  printf '%s\n' "$st" | grep -qxF "$line" && pass "state has $line" || fail "state lacks $line"
done
grep -qxF "API_IMAGE=$API" "$ETC/release-$VERSION.env" && grep -qxF "WEB_IMAGE=$WEB" "$ETC/release-$VERSION.env" \
  && pass "release-env images replaced" || fail "release-env images not replaced"
grep -q "old release.sh" "$OPT/release.sh.before-$VERSION" && pass "previous release.sh kept" || fail "previous release.sh not kept"
cmp -s "$OPT/release.sh" "$REPO/deploy/release.sh" && pass "release.sh installed" || fail "release.sh not installed"
[ -x "$OPT/release-run.sh" ] && pass "release-run.sh installed" || fail "release-run.sh not installed"
grep -q -- "--dry-run" "$CALLS" && pass "dry-run called" || fail "dry-run not called"
grep -qF "$OLD_API node node_modules/@aidevteam/db/dist/admin-cli.js release manifest create conix aidevteam" "$CALLS" \
  && pass "manifest registered with running api image" || fail "manifest not registered with running api image"
grep -q "docker compose\|up -d" "$CALLS" && fail "prepare touched running containers" || pass "prepare did not touch running containers"

# 2. manifest checksum mismatch
reset_vps
out="$(M_SHA="$(printf '0%.0s' {1..64})" run_prepare)"; rc=$?
expect "manifest checksum mismatch stops" 1 "$rc" "$out" "STOP A1 manifest.json sha256 mismatch"
grep -q "docker pull" "$CALLS" && fail "pulled after checksum mismatch" || pass "nothing pulled after checksum mismatch"

# 3. wrong flags
reset_vps
out="$(FLAGS=WORKER_API_ENABLED run_prepare)"; rc=$?
expect "unexpected enabled flag stops" 1 "$rc" "$out" "STOP A5 enabled flags differ"

# 4. migration already applied
reset_vps
out="$(FAKE_MIG='0047|fake_first' run_prepare)"; rc=$?
expect "migration already applied stops" 1 "$rc" "$out" "STOP A6 database is at 0047|fake_first"

# 4b. PostgreSQL older than 14 (migration 0065 needs multiranges), or an unreadable version
for bad in 130018 "" "16.4"; do
  reset_vps
  out="$(FAKE_PG_NUM="${bad:- }" run_prepare)"; rc=$?
  expect "server_version_num '$bad' stops" 1 "$rc" "$out" "STOP A6" "server_version_num"
  [ ! -e "$STATE/$VERSION.state" ] && pass "no state written for '$bad'" || fail "state written for '$bad'"
done
reset_vps
out="$(FAKE_PG_NUM=140000 run_prepare)"; rc=$?
expect "PostgreSQL 14.0 accepted" 0 "$rc" "$out" "OK   A6"

# 5. changed deploy script
reset_vps
echo "# changed on VPS" >> "$OPT/deploy.sh"
out="$(run_prepare)"; rc=$?
expect "changed deploy script stops" 1 "$rc" "$out" "STOP A2 deploy scripts differ from the repo: deploy.sh"
out="$(run_prepare --install-changed-scripts)"; rc=$?
expect "changed deploy script installed with flag" 0 "$rc" "$out" "installed deploy.sh"
grep -q "changed on VPS" "$OPT/deploy.sh.before-$VERSION" && pass "previous deploy.sh kept" || fail "previous deploy.sh not kept"

# 6. run in flight
reset_vps
out="$(FAKE_INFLIGHT=2 run_prepare)"; rc=$?
expect "remote_coding run in flight stops" 1 "$rc" "$out" "STOP A9 2 remote_coding run(s)"
[ -e "$STATE/$VERSION.state" ] && fail "state written despite A9 stop" || pass "no state after A9 stop"

# 7. registered digest differs
reset_vps
out="$(FAKE_ADMIN_OUT="digest=sha256:$(printf '1%.0s' {1..64}) target_sha=$TARGET_SHA created" run_prepare)"; rc=$?
expect "registered digest mismatch stops" 1 "$rc" "$out" "STOP A8 registered digest differs"

# 8. dry-run failure
reset_vps
out="$(FAKE_DRYRUN_RC=1 run_prepare)"; rc=$?
expect "dry-run failure stops" 1 "$rc" "$out" "STOP A7 dry-run failed"

# 9. wrong release-env permissions
reset_vps
out="$(FAKE_STAT='root:root 644' run_prepare)"; rc=$?
expect "release-env permissions stop" 1 "$rc" "$out" "STOP A3"

# 10. bad arguments
out="$(bash "$SCRIPT" --manifest-path ../etc/passwd 2>&1)"; rc=$?
expect "bad manifest path rejected" 2 "$rc" "$out" "invalid argument"
out="$(FLAGS=NOT_A_REAL_FLAG run_prepare)"; rc=$?
expect "unknown flag rejected" 2 "$rc" "$out" "unknown flag"
out="$(FAKE_UID=0 run_prepare)"; rc=$?
expect "refuses to run as root" 1 "$rc" "$out" "not with sudo"

# 11. no migrations in manifest -> expected migration is the current one
reset_vps
sed -i 's/"migrations": \[.*\]/"migrations": []/' "$REPO/docs/releases/9.9/manifest.json"
out="$(M_SHA="$(sha256sum "$REPO/docs/releases/9.9/manifest.json" | cut -d' ' -f1)" run_prepare)"; rc=$?
expect "no migrations keeps current" 0 "$rc" "$out" "expected after release 0046|fake_previous"

# 12. node fallback when python3 is unusable
reset_vps
hide_python
out="$(M_SHA="$(sha256sum "$REPO/docs/releases/9.9/manifest.json" | cut -d" " -f1)" run_prepare)"; rc=$?
expect "node fallback parses manifest" 0 "$rc" "$out" "OK   A1b manifest release_version=$VERSION"

# 13. field finding: default per-release src left by root is removed with sudo (exact path only)
reset_vps
hide_python
DEF_SRC="$TMP/aidevteam-src-9.9"
mkdir -p "$DEF_SRC/.git"; touch "$DEF_SRC/.git/description"
out="$(M_SHA="$(sha256sum "$REPO/docs/releases/9.9/manifest.json" | cut -d" " -f1)" FAKE_SRC_OWNER=root run_prepare)"; rc=$?
expect "root-owned default src removed with sudo" 0 "$rc" "$out" "src=$DEF_SRC"
grep -qxF "sudo rm -rf -- $DEF_SRC" "$CALLS" && pass "sudo rm only on the exact default path" || fail "sudo rm not called on default src"
reset_vps
OTHER_SRC="$TMP/custom-src"; mkdir -p "$OTHER_SRC"
out="$(M_SHA="$(sha256sum "$REPO/docs/releases/9.9/manifest.json" | cut -d" " -f1)" FAKE_SRC_OWNER=root run_prepare --src "$OTHER_SRC")"; rc=$?
expect "root-owned custom src stops" 1 "$rc" "$out" "STOP A1 $OTHER_SRC exists and is not owned by operator"
grep -q "^sudo rm" "$CALLS" && fail "sudo rm used on a custom src" || pass "no sudo rm on a custom src"

# 14. field finding: psql runs as root with PG* from the release-env and -w (never prompts)
reset_vps
out="$(M_SHA="$(sha256sum "$REPO/docs/releases/9.9/manifest.json" | cut -d" " -f1)" run_prepare)"; rc=$?
expect "psql via release-env" 0 "$rc" "$out" "OK   A6 current 0046|fake_previous"
grep -qxF "psql PGHOST=192.168.250.40 PGUSER=aidevteam PGDATABASE=aidevteam PGPASSFILE=/etc/aidevteam/fake.pgpass -w" "$CALLS" \
  && pass "psql gets PG* from release-env and -w" || fail "psql not called with release-env PG* and -w"
reset_vps
printf 'API_IMAGE=%s\nWEB_IMAGE=%s\n' "$OLD_API" "$OLD_API" > "$ETC/release-nopg.env"
out="$(M_SHA="$(sha256sum "$REPO/docs/releases/9.9/manifest.json" | cut -d" " -f1)" bash "$SCRIPT" --manifest-path docs/releases/9.9/manifest.json \
  --manifest-sha256 "$(sha256sum "$REPO/docs/releases/9.9/manifest.json" | cut -d" " -f1)" --release-sh-sha256 "$RELEASE_SH_SHA" \
  --manifest-digest "$DIGEST" --expected-flags WORKER_API_ENABLED,CLAUDE_MANAGER_ENABLED --prev-env "$ETC/release-nopg.env" \
  --not-before "2026-12-20 09:00" --github-user-id 1001 2>&1)"; rc=$?
expect "release-env without PG keys stops" 1 "$rc" "$out" "STOP A3" "needs valid PGHOST"
reset_vps
printf 'API_IMAGE=%s\nWEB_IMAGE=%s\nPGHOST=bad host;rm\nPGUSER=aidevteam\nPGDATABASE=aidevteam\n' "$OLD_API" "$OLD_API" > "$ETC/release-badpg.env"
out="$(bash "$SCRIPT" --manifest-path docs/releases/9.9/manifest.json \
  --manifest-sha256 "$(sha256sum "$REPO/docs/releases/9.9/manifest.json" | cut -d" " -f1)" --release-sh-sha256 "$RELEASE_SH_SHA" \
  --manifest-digest "$DIGEST" --expected-flags WORKER_API_ENABLED,CLAUDE_MANAGER_ENABLED --prev-env "$ETC/release-badpg.env" \
  --not-before "2026-12-20 09:00" --github-user-id 1001 2>&1)"; rc=$?
expect "invalid PGHOST stops" 1 "$rc" "$out" "STOP A3" "needs valid PGHOST"

# 12. patch release folder docs/releases/X.Y.Z/ is accepted (0.9.1 next to 0.9 of 0.9.0)
reset_vps
rm -rf "$REPO/docs/releases/9.9.1"; cp -r "$REPO/docs/releases/9.9" "$REPO/docs/releases/9.9.1"
out="$(M_SHA="$(sha256sum "$REPO/docs/releases/9.9.1/manifest.json" | cut -d' ' -f1)" bash "$SCRIPT" --manifest-path docs/releases/9.9.1/manifest.json \
  --manifest-sha256 "$(sha256sum "$REPO/docs/releases/9.9.1/manifest.json" | cut -d' ' -f1)" --release-sh-sha256 "$RELEASE_SH_SHA" \
  --manifest-digest "$DIGEST" --expected-flags WORKER_API_ENABLED,CLAUDE_MANAGER_ENABLED --prev-env "$ETC/release-9.8.env" \
  --not-before "2026-12-20 09:00" --github-user-id 1001 2>&1)"; rc=$?
expect "patch release folder accepted" 0 "$rc" "$out" "OK   A1 checksums" "/approve-production $DIGEST"
rm -rf "$REPO/docs/releases/9.9.1"
for p in docs/releases/9.9.1.1/manifest.json docs/releases/9/manifest.json docs/releases/9.9.x/manifest.json docs/releases/9.9.1/../manifest.json; do
  out="$(bash "$SCRIPT" --manifest-path "$p" 2>&1)"; rc=$?
  expect "bad manifest path $p rejected" 2 "$rc" "$out" "invalid argument"
done

# 15. OPS-16: SDK_AGENT_ENABLED=true in app.env is detected by A5 and accepted in --expected-flags
reset_vps
orig_app_env="$(cat "$ETC/app.env")"
m15_sha="$(sha256sum "$REPO/docs/releases/9.9/manifest.json" | cut -d' ' -f1)"
printf '%s\nSDK_AGENT_ENABLED=true\n' "$orig_app_env" > "$ETC/app.env"
out="$(M_SHA="$m15_sha" FLAGS=WORKER_API_ENABLED,CLAUDE_MANAGER_ENABLED run_prepare)"; rc=$?
expect "A5 detects unexpected SDK_AGENT_ENABLED=true and stops" 1 "$rc" "$out" \
  "STOP A5 enabled flags differ: got 'CLAUDE_MANAGER_ENABLED,SDK_AGENT_ENABLED,WORKER_API_ENABLED', expected 'CLAUDE_MANAGER_ENABLED,WORKER_API_ENABLED'"
out="$(M_SHA="$m15_sha" FLAGS=SDK_AGENT_ENABLED,WORKER_API_ENABLED,CLAUDE_MANAGER_ENABLED run_prepare)"; rc=$?
expect "A5 accepts SDK_AGENT_ENABLED when listed in --expected-flags" 0 "$rc" "$out" \
  "OK   A5 CLAUDE_MANAGER_ENABLED,SDK_AGENT_ENABLED,WORKER_API_ENABLED"
printf '%s\n' "$orig_app_env" > "$ETC/app.env"

# 16. OPS-19: GEMINI_CODING_ENABLED=true in app.env is detected by A5 and accepted in --expected-flags
reset_vps
orig_app_env="$(cat "$ETC/app.env")"
m16_sha="$(sha256sum "$REPO/docs/releases/9.9/manifest.json" | cut -d' ' -f1)"
printf '%s\nGEMINI_CODING_ENABLED=true\n' "$orig_app_env" > "$ETC/app.env"
out="$(M_SHA="$m16_sha" FLAGS=WORKER_API_ENABLED,CLAUDE_MANAGER_ENABLED run_prepare)"; rc=$?
expect "A5 detects unexpected GEMINI_CODING_ENABLED=true and stops" 1 "$rc" "$out" \
  "STOP A5 enabled flags differ: got 'CLAUDE_MANAGER_ENABLED,GEMINI_CODING_ENABLED,WORKER_API_ENABLED', expected 'CLAUDE_MANAGER_ENABLED,WORKER_API_ENABLED'"
out="$(M_SHA="$m16_sha" FLAGS=GEMINI_CODING_ENABLED,WORKER_API_ENABLED,CLAUDE_MANAGER_ENABLED run_prepare)"; rc=$?
expect "A5 accepts GEMINI_CODING_ENABLED when listed in --expected-flags" 0 "$rc" "$out" \
  "OK   A5 CLAUDE_MANAGER_ENABLED,GEMINI_CODING_ENABLED,WORKER_API_ENABLED"
printf '%s\n' "$orig_app_env" > "$ETC/app.env"

# 17. REL-0150: SUPPORT_EVIDENCE_CONNECTORS_ENABLED=true in app.env is detected by A5 and accepted in --expected-flags
reset_vps
orig_app_env="$(cat "$ETC/app.env")"
m17_sha="$(sha256sum "$REPO/docs/releases/9.9/manifest.json" | cut -d" " -f1)"
printf "%s\nSUPPORT_EVIDENCE_CONNECTORS_ENABLED=true\n" "$orig_app_env" > "$ETC/app.env"
out="$(M_SHA="$m17_sha" FLAGS=WORKER_API_ENABLED,CLAUDE_MANAGER_ENABLED run_prepare)"; rc=$?
expect "A5 detects unexpected SUPPORT_EVIDENCE_CONNECTORS_ENABLED=true and stops" 1 "$rc" "$out" \
  "STOP A5 enabled flags differ: got 'CLAUDE_MANAGER_ENABLED,SUPPORT_EVIDENCE_CONNECTORS_ENABLED,WORKER_API_ENABLED', expected 'CLAUDE_MANAGER_ENABLED,WORKER_API_ENABLED'"
out="$(M_SHA="$m17_sha" FLAGS=SUPPORT_EVIDENCE_CONNECTORS_ENABLED,WORKER_API_ENABLED,CLAUDE_MANAGER_ENABLED run_prepare)"; rc=$?
expect "A5 accepts SUPPORT_EVIDENCE_CONNECTORS_ENABLED when listed in --expected-flags" 0 "$rc" "$out" \
  "OK   A5 CLAUDE_MANAGER_ENABLED,SUPPORT_EVIDENCE_CONNECTORS_ENABLED,WORKER_API_ENABLED"
printf "%s\n" "$orig_app_env" > "$ETC/app.env"

# 18. OPS-20: A9 reports active (heartbeat < 15 min) vs total registered workers and writes active count to REMOTE_WORKERS
reset_vps
m18_sha="$(sha256sum "$REPO/docs/releases/9.9/manifest.json" | cut -d' ' -f1)"
out="$(M_SHA="$m18_sha" FAKE_WORKERS=24 FAKE_ACTIVE_WORKERS=3 run_prepare)"; rc=$?
expect "A9 reports 3 active of 24 registered workers" 0 "$rc" "$out" \
  "OK   A9 0 runs in flight; 3 active remote worker instance(s) (heartbeat < 15 min), 24 registered"
grep -qxF "REMOTE_WORKERS=3" "$STATE/$VERSION.state" \
  && pass "state has REMOTE_WORKERS=3" || fail "state lacks REMOTE_WORKERS=3"

reset_vps
out="$(M_SHA="$m18_sha" FAKE_WORKERS=24 FAKE_ACTIVE_WORKERS=0 run_prepare)"; rc=$?
expect "A9 reports 0 active of 24 registered workers" 0 "$rc" "$out" \
  "OK   A9 0 runs in flight; 0 active remote worker instance(s) (heartbeat < 15 min), 24 registered"
grep -qxF "REMOTE_WORKERS=0" "$STATE/$VERSION.state" \
  && pass "state has REMOTE_WORKERS=0" || fail "state lacks REMOTE_WORKERS=0"

# 19. OPS-21: WORKER_INSTANCE_RETENTION_ENABLED=true in app.env is detected by A5 and accepted in --expected-flags
reset_vps
orig_app_env="$(cat "$ETC/app.env")"
m19_sha="$(sha256sum "$REPO/docs/releases/9.9/manifest.json" | cut -d' ' -f1)"
printf '%s\nWORKER_INSTANCE_RETENTION_ENABLED=true\n' "$orig_app_env" > "$ETC/app.env"
out="$(M_SHA="$m19_sha" FLAGS=WORKER_API_ENABLED,CLAUDE_MANAGER_ENABLED run_prepare)"; rc=$?
expect "A5 detects unexpected WORKER_INSTANCE_RETENTION_ENABLED=true and stops" 1 "$rc" "$out" \
  "STOP A5 enabled flags differ: got 'CLAUDE_MANAGER_ENABLED,WORKER_API_ENABLED,WORKER_INSTANCE_RETENTION_ENABLED', expected 'CLAUDE_MANAGER_ENABLED,WORKER_API_ENABLED'"
out="$(M_SHA="$m19_sha" FLAGS=WORKER_INSTANCE_RETENTION_ENABLED,WORKER_API_ENABLED,CLAUDE_MANAGER_ENABLED run_prepare)"; rc=$?
expect "A5 accepts WORKER_INSTANCE_RETENTION_ENABLED when listed in --expected-flags" 0 "$rc" "$out" \
  "OK   A5 CLAUDE_MANAGER_ENABLED,WORKER_API_ENABLED,WORKER_INSTANCE_RETENTION_ENABLED"
printf '%s\n' "$orig_app_env" > "$ETC/app.env"

# 20. REL-0160: DOCS_DRAFT_ENABLED=true in app.env is detected by A5 and accepted in --expected-flags
reset_vps
orig_app_env="$(cat "$ETC/app.env")"
m20_sha="$(sha256sum "$REPO/docs/releases/9.9/manifest.json" | cut -d' ' -f1)"
printf '%s\nDOCS_DRAFT_ENABLED=true\n' "$orig_app_env" > "$ETC/app.env"
out="$(M_SHA="$m20_sha" FLAGS=WORKER_API_ENABLED,CLAUDE_MANAGER_ENABLED run_prepare)"; rc=$?
expect "A5 detects unexpected DOCS_DRAFT_ENABLED=true and stops" 1 "$rc" "$out" \
  "STOP A5 enabled flags differ: got 'CLAUDE_MANAGER_ENABLED,DOCS_DRAFT_ENABLED,WORKER_API_ENABLED', expected 'CLAUDE_MANAGER_ENABLED,WORKER_API_ENABLED'"
out="$(M_SHA="$m20_sha" FLAGS=DOCS_DRAFT_ENABLED,WORKER_API_ENABLED,CLAUDE_MANAGER_ENABLED run_prepare)"; rc=$?
expect "A5 accepts DOCS_DRAFT_ENABLED when listed in --expected-flags" 0 "$rc" "$out" \
  "OK   A5 CLAUDE_MANAGER_ENABLED,DOCS_DRAFT_ENABLED,WORKER_API_ENABLED"
printf '%s\n' "$orig_app_env" > "$ETC/app.env"

# 20b. P1-08F: AUDIT_SEAL_ENABLED=true in app.env is detected by A5 and accepted in --expected-flags
reset_vps
orig_app_env="$(cat "$ETC/app.env")"
m20b_sha="$(sha256sum "$REPO/docs/releases/9.9/manifest.json" | cut -d' ' -f1)"
printf '%s\nAUDIT_SEAL_ENABLED=true\n' "$orig_app_env" > "$ETC/app.env"
out="$(M_SHA="$m20b_sha" FLAGS=WORKER_API_ENABLED,CLAUDE_MANAGER_ENABLED run_prepare)"; rc=$?
expect "A5 detects unexpected AUDIT_SEAL_ENABLED=true and stops" 1 "$rc" "$out" \
  "STOP A5 enabled flags differ: got 'AUDIT_SEAL_ENABLED,CLAUDE_MANAGER_ENABLED,WORKER_API_ENABLED', expected 'CLAUDE_MANAGER_ENABLED,WORKER_API_ENABLED'"
out="$(M_SHA="$m20b_sha" FLAGS=AUDIT_SEAL_ENABLED,WORKER_API_ENABLED,CLAUDE_MANAGER_ENABLED run_prepare)"; rc=$?
expect "A5 accepts AUDIT_SEAL_ENABLED when listed in --expected-flags" 0 "$rc" "$out" \
  "OK   A5 AUDIT_SEAL_ENABLED,CLAUDE_MANAGER_ENABLED,WORKER_API_ENABLED"
printf '%s\n' "$orig_app_env" > "$ETC/app.env"

# 20c. P8-03B: SUPPORT_ANSWER_ENABLED=true in app.env is detected by A5 and accepted in --expected-flags
reset_vps
orig_app_env="$(cat "$ETC/app.env")"
m20c_sha="$(sha256sum "$REPO/docs/releases/9.9/manifest.json" | cut -d' ' -f1)"
printf '%s\nSUPPORT_ANSWER_ENABLED=true\n' "$orig_app_env" > "$ETC/app.env"
out="$(M_SHA="$m20c_sha" FLAGS=WORKER_API_ENABLED,CLAUDE_MANAGER_ENABLED run_prepare)"; rc=$?
expect "A5 detects unexpected SUPPORT_ANSWER_ENABLED=true and stops" 1 "$rc" "$out" \
  "STOP A5 enabled flags differ: got 'CLAUDE_MANAGER_ENABLED,SUPPORT_ANSWER_ENABLED,WORKER_API_ENABLED', expected 'CLAUDE_MANAGER_ENABLED,WORKER_API_ENABLED'"
out="$(M_SHA="$m20c_sha" FLAGS=SUPPORT_ANSWER_ENABLED,WORKER_API_ENABLED,CLAUDE_MANAGER_ENABLED run_prepare)"; rc=$?
expect "A5 accepts SUPPORT_ANSWER_ENABLED when listed in --expected-flags" 0 "$rc" "$out" \
  "OK   A5 CLAUDE_MANAGER_ENABLED,SUPPORT_ANSWER_ENABLED,WORKER_API_ENABLED"
printf '%s\n' "$orig_app_env" > "$ETC/app.env"

# 21. OPS-22: real policies/approval-policy.yaml parsed; both windows accepted (09:00 and 17:00)
reset_vps
m21_sha="$(sha256sum "$REPO/docs/releases/9.9/manifest.json" | cut -d' ' -f1)"
cmp -s "$REPO/policies/approval-policy.yaml" "$ROOT/policies/approval-policy.yaml" \
  && pass "real policies/approval-policy.yaml used" || fail "real policies/approval-policy.yaml mismatch"
out="$(M_SHA="$m21_sha" NB="2026-12-20 09:00" run_prepare)"; rc=$?
expect "real policy accepts 09:00 window" 0 "$rc" "$out" "OK   A1c --not-before 09:00 is a release window"
reset_vps
out="$(M_SHA="$m21_sha" NB="2026-12-20 17:00" run_prepare)"; rc=$?
expect "real policy accepts 17:00 window" 0 "$rc" "$out" "OK   A1c --not-before 17:00 is a release window"
grep -qxF "NOT_BEFORE=2026-12-20 17:00" "$STATE/$VERSION.state" \
  && pass "state has NOT_BEFORE=2026-12-20 17:00" || fail "state lacks NOT_BEFORE=2026-12-20 17:00"

# 22. OPS-22: 08:45 and 14:00 rejected with windows + early tolerance message, and nothing changed on host
reset_vps
out="$(M_SHA="$m21_sha" NB="2026-12-20 08:45" run_prepare)"; rc=$?
expect "08:45 rejected before host change" 1 "$rc" "$out" "STOP A1c" "09:00, 17:00" "15 minutes early"
grep -qxF "echo old release.sh" "$OPT/release.sh" && pass "rejected 08:45 kept old release.sh" || fail "rejected 08:45 modified release.sh"
[ ! -e "$OPT/release.sh.before-$VERSION" ] && [ ! -e "$OPT/release-run.sh" ] && [ ! -e "$ETC/release-$VERSION.env" ] && [ ! -e "$STATE/$VERSION.state" ] \
  && pass "rejected 08:45 changed nothing on host" || fail "rejected 08:45 left host artifacts"
[ ! -s "$CALLS" ] && pass "rejected 08:45 made no docker/psql/release.sh calls" || fail "rejected 08:45 ran host commands"

reset_vps
out="$(M_SHA="$m21_sha" NB="2026-12-20 14:00" run_prepare)"; rc=$?
expect "14:00 rejected with windows and tolerance message" 1 "$rc" "$out" "STOP A1c" "09:00, 17:00" "15 minutes early"
[ ! -e "$STATE/$VERSION.state" ] && [ ! -e "$ETC/release-$VERSION.env" ] \
  && pass "rejected 14:00 changed nothing on host" || fail "rejected 14:00 left host artifacts"

# 23. OPS-22: missing policy file or missing key fails closed
reset_vps
rm -f "$REPO/policies/approval-policy.yaml"
out="$(M_SHA="$m21_sha" NB="2026-12-20 09:00" run_prepare)"; rc=$?
expect "missing approval-policy.yaml fails closed" 1 "$rc" "$out" "STOP A1c missing"
[ ! -e "$STATE/$VERSION.state" ] && [ ! -e "$ETC/release-$VERSION.env" ] \
  && pass "missing policy file changed nothing on host" || fail "missing policy file modified host"

reset_vps
grep -v "early_deploy_tolerance_minutes:" "$ROOT/policies/approval-policy.yaml" > "$REPO/policies/approval-policy.yaml"
out="$(M_SHA="$m21_sha" NB="2026-12-20 09:00" run_prepare)"; rc=$?
expect "missing early_deploy_tolerance_minutes fails closed" 1 "$rc" "$out" "STOP A1c"

reset_vps
sed '/execution_windows_local:/,/max_batches_per_project_per_day:/{/max_batches_per_project_per_day:/!d}' \
  "$ROOT/policies/approval-policy.yaml" > "$REPO/policies/approval-policy.yaml"
out="$(M_SHA="$m21_sha" NB="2026-12-20 09:00" run_prepare)"; rc=$?
expect "missing execution_windows_local fails closed" 1 "$rc" "$out" "STOP A1c"

# 24. OPS-22: malformed window or tolerance value fails closed; quoting & comments tolerated
reset_vps
sed "s/- '09:00'/- '25:00'/" "$ROOT/policies/approval-policy.yaml" > "$REPO/policies/approval-policy.yaml"
out="$(M_SHA="$m21_sha" NB="2026-12-20 17:00" run_prepare)"; rc=$?
expect "malformed window value 25:00 fails closed" 1 "$rc" "$out" "STOP A1c"

reset_vps
sed "s/early_deploy_tolerance_minutes: 15/early_deploy_tolerance_minutes: abc/" \
  "$ROOT/policies/approval-policy.yaml" > "$REPO/policies/approval-policy.yaml"
out="$(M_SHA="$m21_sha" NB="2026-12-20 09:00" run_prepare)"; rc=$?
expect "malformed tolerance value abc fails closed" 1 "$rc" "$out" "STOP A1c"

reset_vps
sed -e 's/- '\''09:00'\''/- "09:00"  # morning/' -e 's/early_deploy_tolerance_minutes: 15/early_deploy_tolerance_minutes: "15"  # quoted/' \
  "$ROOT/policies/approval-policy.yaml" > "$REPO/policies/approval-policy.yaml"
out="$(M_SHA="$m21_sha" NB="2026-12-20 09:00" run_prepare)"; rc=$?
expect "double-quoted values and comments tolerated" 0 "$rc" "$out" "OK   A1c --not-before 09:00 is a release window"

# 25. OPS-22: tolerance mismatch between policy and release-run.sh stops before host changes
reset_vps
sed "s/early_deploy_tolerance_minutes: 15/early_deploy_tolerance_minutes: 10/" \
  "$ROOT/policies/approval-policy.yaml" > "$REPO/policies/approval-policy.yaml"
out="$(M_SHA="$m21_sha" NB="2026-12-20 09:00" run_prepare)"; rc=$?
expect "tolerance mismatch stops" 1 "$rc" "$out" "STOP A1c early_deploy_tolerance_minutes" "EARLY_SECONDS"
[ ! -e "$STATE/$VERSION.state" ] && [ ! -e "$ETC/release-$VERSION.env" ] && [ ! -s "$CALLS" ] \
  && pass "tolerance mismatch changed nothing on host" || fail "tolerance mismatch modified host"

# 26. OPS-22: policy exempts emergency_hotfix from the windows; kind comes from the checksum-verified manifest
m26="$REPO/docs/releases/9.9/manifest.json"; cp "$m26" "$TMP/manifest.orig"
hotfix_run() { # <sed expression applied to the manifest> <not-before>
  sed "$1" "$TMP/manifest.orig" > "$m26"
  out="$(M_SHA="$(sha256sum "$m26" | cut -d' ' -f1)" NB="$2" run_prepare)"; rc=$?
}
HF='s/"kind": "release_train"/"kind": "emergency_hotfix", "incident_id": "INC-20261220-001"/'
reset_vps; hotfix_run "$HF" "2026-12-20 03:20"
expect "hotfix outside the windows accepted" 0 "$rc" "$out" "OK   A1c emergency_hotfix INC-20261220-001" "/approve-production $DIGEST"
reset_vps; hotfix_run 's/"kind": "release_train"/"kind": "emergency_hotfix"/' "2026-12-20 03:20"
expect "hotfix without incident_id rejected" 1 "$rc" "$out" "STOP A1c emergency_hotfix manifest without incident_id"
reset_vps; hotfix_run 's/"kind": "release_train"/"kind": "other"/' "2026-12-20 09:00"
expect "unknown kind rejected" 1 "$rc" "$out" "STOP A1c unknown manifest kind"
reset_vps
sed 's/release_train_exempt: true/release_train_exempt: false/' "$ROOT/policies/approval-policy.yaml" > "$REPO/policies/approval-policy.yaml"
hotfix_run "$HF" "2026-12-20 03:20"
expect "hotfix rejected when the policy does not exempt it" 1 "$rc" "$out" "STOP A1c policy does not exempt"
cp "$TMP/manifest.orig" "$m26"

finish
