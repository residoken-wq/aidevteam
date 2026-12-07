#!/usr/bin/env bash
# P7-07 DR drill: migrate & seed (fake) -> backup.sh -> DROP source DB -> restore.sh into empty DB ->
# verify migrate status, row counts, immutability triggers, checksum refusal, non-empty target refusal,
# and print per-step + total elapsed seconds.
# Needs a reachable PostgreSQL (PGHOST/PGPORT/PGUSER, trust or password-file auth) and built db CLI (pnpm build:packages).
# Creates and drops ONLY databases whose names end in _test.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DB_CLI="$ROOT/packages/db/dist"
TMP="$(mktemp -d)"
SRC=dr_src_test
DST=dr_restore_test
DST2=dr_refuse_test
export BACKUP_DIR="$TMP/backups" BACKUP_KEEP=3
unset PGPASSWORD PGDATABASE
: "${PGHOST:?PGHOST is required}"

pass=0; fail=0
ok() { echo "PASS  $1"; pass=$((pass + 1)); }
ko() { echo "FAIL  $1"; [ -n "${2:-}" ] && echo "$2" | sed 's/^/      /'; fail=$((fail + 1)); }
q() { psql -w -X -q -A -t -d "$1" -c "$2"; }
now_ms() { node -e "process.stdout.write(String(Date.now()))"; }
elapsed_s() { node -e "process.stdout.write(((Number(process.argv[2]) - Number(process.argv[1])) / 1000).toFixed(3))" "$1" "$2"; }

cleanup() {
  for db in $SRC $DST $DST2; do
    psql -w -X -q -d postgres -c "DROP DATABASE IF EXISTS $db" >/dev/null 2>&1
  done
  rm -rf "$TMP"
}
trap cleanup EXIT

[ -f "$DB_CLI/cli.js" ] || { echo "db CLI not built (run pnpm build:packages)"; exit 2; }
for db in $SRC $DST $DST2; do
  psql -w -X -q -d postgres -c "SET client_min_messages = warning" -c "DROP DATABASE IF EXISTS $db" -c "CREATE DATABASE $db" >/dev/null || exit 2
done

TABLES="orgs users user_allowlist roles role_bindings projects workers tasks agent_runs release_manifests release_approvals hotfixes hotfix_events notification_outbox audit_events schema_migrations"
counts() {
  for t in $TABLES; do
    printf '%s=%s ' "$t" "$(q "$1" "SELECT count(*) FROM $t" 2>/dev/null || echo ERR)"
  done
}

t_drill_start="$(now_ms)"

# --- 1. Migrate to latest & seed fake data ---------------------------------------------------------------
t_step1_start="$(now_ms)"
export DATABASE_URL="postgres://${PGUSER:-postgres}@${PGHOST}:${PGPORT:-5432}/$SRC"
(
  cd "$ROOT" && \
  node "$DB_CLI/cli.js" up >/dev/null && \
  node "$DB_CLI/seed-cli.js" >/dev/null && \
  node "$DB_CLI/allowlist-cli.js" add 900000003 "dr-drill@example.com" >/dev/null && \
  node "$DB_CLI/admin-cli.js" role grant 900000001 org-test-a org_admin >/dev/null && \
  node "$DB_CLI/admin-cli.js" role grant 900000003 org-test-a viewer >/dev/null
) || { echo "base seed failed"; exit 2; }

cat > "$TMP/manifest.json" <<'JSON'
{
  "manifest_version": 1,
  "project_slug": "example-project",
  "release_version": "0.4.0",
  "kind": "release_train",
  "target_sha": "0123456789abcdef0123456789abcdef01234567",
  "images": [
    {
      "name": "api",
      "ref": "ghcr.io/example-org/api@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    }
  ],
  "pipeline_runs": [
    {
      "workflow": "ci",
      "run_id": "900000001"
    }
  ],
  "pull_requests": [1],
  "migrations": ["0036_agent_runs_metrics_idx"],
  "rollback_plan": "Roll back container to previous approved digest.",
  "policy_version": "1.0.2"
}
JSON

printf '%s\n' "DR drill simulated SEV1 emergency incident justification text." > "$TMP/justification.txt"

(
  cd "$ROOT" && \
  node "$DB_CLI/admin-cli.js" release manifest create org-test-a example-project "$TMP/manifest.json" 900000001 >/dev/null && \
  node "$DB_CLI/admin-cli.js" release hotfix open org-test-a example-project INC-20261207-001 SEV1 "$TMP/justification.txt" 900000001 >/dev/null
) || { echo "release/hotfix seed failed"; exit 2; }

q "$SRC" "
  WITH org_row AS (SELECT id FROM orgs WHERE slug = 'org-test-a'),
       proj_row AS (SELECT p.id, p.org_id FROM projects p JOIN org_row o ON o.id = p.org_id WHERE p.slug = 'example-project'),
       worker_ins AS (
         INSERT INTO workers (org_id, project_id, slug, name, type, workspace_path)
         SELECT org_id, id, 'dr-worker-1', 'DR Worker 1', 'mock', '/srv/workers/dr-drill-1'
         FROM proj_row
         RETURNING id, org_id
       ),
       task_ins AS (
         INSERT INTO tasks (org_id, project_id, number, title, status)
         SELECT org_id, id, 1, 'DR drill task 1', 'BACKLOG'
         FROM proj_row
         RETURNING id, org_id
       ),
       run_ins AS (
         INSERT INTO agent_runs (org_id, task_id, worker_id, status)
         SELECT t.org_id, t.id, w.id, 'QUEUED'
         FROM task_ins t CROSS JOIN worker_ins w
         RETURNING id
       ),
       manifest_row AS (
         SELECT rm.id, rm.org_id, rm.project_id, rm.digest, rm.target_sha
         FROM release_manifests rm JOIN proj_row p ON p.id = rm.project_id
         LIMIT 1
       )
  INSERT INTO release_approvals (
    org_id, project_id, manifest_id, environment, decision, target_sha, release_manifest_digest,
    pipeline_run_id, approver_github_user_id, source_comment_id, source_repo_id, source_comment_url, decided_at
  )
  SELECT
    org_id, project_id, id, 'production', 'approved', target_sha, digest,
    '900000001', 900000001, 900000001, 9000000901,
    'https://github.com/example-org/example-repo/pull/1#issuecomment-900000001', now()
  FROM manifest_row;
" >/dev/null || { echo "sql seed failed"; exit 2; }

q "$SRC" "INSERT INTO audit_events (action, metadata) VALUES ('test.dr_drill_seed', '{\"drill\":true}'::jsonb)" >/dev/null || { echo "audit seed failed"; exit 2; }
unset DATABASE_URL

src_counts="$(counts "$SRC")"
seed_ok=1
for pair in $src_counts; do
  tbl="${pair%%=*}"
  cnt="${pair#*=}"
  if ! [[ "$cnt" =~ ^[0-9]+$ ]] || [ "$cnt" -lt 1 ]; then
    seed_ok=0
    ko "source table $tbl has >= 1 row" "got $pair"
  fi
done
[ "$seed_ok" -eq 1 ] && ok "all seeded tables populated ($src_counts)"
t_step1_end="$(now_ms)"

# --- 2. Backup via deploy/backup.sh ---------------------------------------------------------------------
t_step2_start="$(now_ms)"
backup_out="$(PGDATABASE=$SRC bash "$ROOT/deploy/backup.sh" 2>&1)"
backup_rc=$?
file="$(ls "$BACKUP_DIR"/aidevteam-*.dump 2>/dev/null | head -1)"
if [ "$backup_rc" -eq 0 ] && [ -n "$file" ] && [ -f "$file.sha256" ] && grep -q "backup ok" <<<"$backup_out"; then
  ok "backup.sh created archive + sha256"
else
  ko "backup.sh created archive + sha256" "$backup_out"
fi
t_step2_end="$(now_ms)"

# --- 3. Simulate disaster: DROP DATABASE dr_src_test ----------------------------------------------------
t_step3_start="$(now_ms)"
psql -w -X -q -d postgres -c "DROP DATABASE $SRC" >/dev/null 2>&1
drop_rc=$?
still_exists="$(q postgres "SELECT 1 FROM pg_database WHERE datname = '$SRC'" 2>/dev/null || true)"
if [ "$drop_rc" -eq 0 ] && [ -z "$still_exists" ]; then
  ok "disaster simulated (DROP DATABASE $SRC)"
else
  ko "disaster simulated (DROP DATABASE $SRC)" "rc=$drop_rc exists=$still_exists"
fi
t_step3_end="$(now_ms)"

# --- 4. Restore via deploy/restore.sh into empty dr_restore_test ----------------------------------------
t_step4_start="$(now_ms)"
if [ -n "$file" ] && [ -f "$file" ]; then
  restore_out="$(bash "$ROOT/deploy/restore.sh" --file "$file" --target-db $DST --yes 2>&1)"
  restore_rc=$?
else
  restore_out="missing backup archive from step 2"
  restore_rc=1
fi
if [ "$restore_rc" -eq 0 ] && grep -q "restore ok" <<<"$restore_out"; then
  ok "restore.sh restored into empty $DST"
else
  ko "restore.sh restored into empty $DST" "$restore_out"
fi
t_step4_end="$(now_ms)"

# --- 5. Post-restore verification -----------------------------------------------------------------------
t_step5_start="$(now_ms)"

# (a) migrate status has no pending migrations
status_out="$(DATABASE_URL="postgres://${PGUSER:-postgres}@${PGHOST}:${PGPORT:-5432}/$DST" node "$DB_CLI/cli.js" status 2>&1)"
status_rc=$?
if [ "$status_rc" -eq 0 ] && grep -q '"pending":\[\]' <<<"$status_out"; then
  ok "(a) migrate status has 0 pending migrations"
else
  ko "(a) migrate status has 0 pending migrations" "$status_out"
fi

# (b) row counts match snapshot captured before step 3
dst_counts="$(counts "$DST")"
if [ "$src_counts" = "$dst_counts" ]; then
  ok "(b) row counts match across all seeded tables"
else
  ko "(b) row counts match across all seeded tables" "src: $src_counts"$'\n'"dst: $dst_counts"
fi

# (c) immutability triggers refuse UPDATE and DELETE on append-only/protected tables
check_immutable() {
  local tbl="$1" update_sql="$2" out rc
  out="$(q "$DST" "$update_sql" 2>&1)"; rc=$?
  if [ "$rc" -ne 0 ] && grep -qE "append-only|immutable" <<<"$out"; then
    ok "(c) trigger blocks UPDATE on $tbl"
  else
    ko "(c) trigger blocks UPDATE on $tbl" "rc=$rc out=$out"
  fi
  out="$(q "$DST" "DELETE FROM $tbl" 2>&1)"; rc=$?
  if [ "$rc" -ne 0 ] && grep -qE "append-only|immutable" <<<"$out"; then
    ok "(c) trigger blocks DELETE on $tbl"
  else
    ko "(c) trigger blocks DELETE on $tbl" "rc=$rc out=$out"
  fi
}

check_immutable "audit_events"      "UPDATE audit_events SET action = 'tampered.event'"
check_immutable "release_manifests" "UPDATE release_manifests SET release_version = '9.9.9'"
check_immutable "release_approvals" "UPDATE release_approvals SET decision = 'rejected'"
check_immutable "hotfix_events"     "UPDATE hotfix_events SET to_state = 'CANCELLED'"
check_immutable "notification_outbox" "UPDATE notification_outbox SET payload = '{}'::jsonb"

# (d) corrupted checksum on a copy -> restore.sh refuses and leaves target untouched
if [ -n "$file" ] && [ -f "$file" ]; then
  mkdir -p "$TMP/corrupt"
  corrupt_file="$TMP/corrupt/aidevteam-20000101T000000Z.dump"
  cp "$file" "$corrupt_file"
  cp "$file.sha256" "$corrupt_file.sha256"
  node -e "const fs = require('fs'); const p = process.argv[1]; const b = fs.readFileSync(p); b[b.length - 1] ^= 0xff; fs.writeFileSync(p, b);" "$corrupt_file"
  bad_out="$(bash "$ROOT/deploy/restore.sh" --file "$corrupt_file" --target-db $DST2 --yes 2>&1)"
  bad_rc=$?
  dst2_tables="$(q "$DST2" "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'" 2>/dev/null || echo ERR)"
  if [ "$bad_rc" -ne 0 ] && grep -q "checksum mismatch" <<<"$bad_out" && [ "$dst2_tables" = "0" ]; then
    ok "(d) corrupted checksum refused and target untouched"
  else
    ko "(d) corrupted checksum refused and target untouched" "rc=$bad_rc tables=$dst2_tables out=$bad_out"
  fi
else
  ko "(d) corrupted checksum refused and target untouched" "missing backup archive from step 2"
fi

# (e) restore into non-empty target -> restore.sh refuses
if [ -n "$file" ] && [ -f "$file" ]; then
  nonempty_out="$(bash "$ROOT/deploy/restore.sh" --file "$file" --target-db $DST --yes 2>&1)"
  nonempty_rc=$?
  if [ "$nonempty_rc" -ne 0 ] && grep -q "not empty" <<<"$nonempty_out"; then
    ok "(e) restore into non-empty DB refused"
  else
    ko "(e) restore into non-empty DB refused" "rc=$nonempty_rc out=$nonempty_out"
  fi
else
  ko "(e) restore into non-empty DB refused" "missing backup archive from step 2"
fi

t_step5_end="$(now_ms)"
t_drill_end="$(now_ms)"

# --- 6. Print timings & summary -------------------------------------------------------------------------
echo "--- timings (seconds) ---"
echo "step_1_migrate_seed=$(elapsed_s "$t_step1_start" "$t_step1_end")s"
echo "step_2_backup=$(elapsed_s "$t_step2_start" "$t_step2_end")s"
echo "step_3_disaster_drop=$(elapsed_s "$t_step3_start" "$t_step3_end")s"
echo "step_4_restore=$(elapsed_s "$t_step4_start" "$t_step4_end")s"
echo "step_5_verify=$(elapsed_s "$t_step5_start" "$t_step5_end")s"
echo "total=$(elapsed_s "$t_drill_start" "$t_drill_end")s"
echo "---"
echo "passed=$pass failed=$fail"
[ "$fail" -eq 0 ]
