#!/usr/bin/env bash
# P1-11 test: seed (fake) → backup.sh → restore.sh into an empty DB → compare. Needs a reachable PostgreSQL
# (PGHOST/PGPORT/PGUSER, trust or password-file auth) and the built db CLI (pnpm build:packages).
# Creates and drops ONLY databases whose names end in _test.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DB_CLI="$ROOT/packages/db/dist"
TMP="$(mktemp -d)"
SRC=backup_src_test
DST=backup_dst_test
DST2=backup_dst2_test
export BACKUP_DIR="$TMP/backups" BACKUP_KEEP=3
unset PGPASSWORD PGDATABASE
: "${PGHOST:?PGHOST is required}"

pass=0; fail=0
ok() { echo "PASS  $1"; pass=$((pass + 1)); }
ko() { echo "FAIL  $1"; [ -n "${2:-}" ] && echo "$2" | sed 's/^/      /'; fail=$((fail + 1)); }
q() { psql -w -X -q -A -t -d "$1" -c "$2"; }
cleanup() {
  for db in $SRC $DST $DST2; do psql -w -X -q -d postgres -c "DROP DATABASE IF EXISTS $db" >/dev/null 2>&1; done
  rm -rf "$TMP"
}
trap cleanup EXIT

[ -f "$DB_CLI/cli.js" ] || { echo "db CLI not built (run pnpm build:packages)"; exit 2; }
for db in $SRC $DST $DST2; do psql -w -X -q -d postgres -c "SET client_min_messages = warning" -c "DROP DATABASE IF EXISTS $db" -c "CREATE DATABASE $db" >/dev/null || exit 2; done

# --- seed fake data in the source -----------------------------------------------------------------------
export DATABASE_URL="postgres://${PGUSER:-postgres}@${PGHOST}:${PGPORT:-5432}/$SRC"
node "$DB_CLI/cli.js" up >/dev/null 2>&1 && node "$DB_CLI/seed-cli.js" >/dev/null 2>&1 \
  && node "$DB_CLI/admin-cli.js" role grant 900000001 org-test-a org_admin >/dev/null 2>&1 || { echo "seed failed"; exit 2; }
q $SRC "INSERT INTO audit_events (action, metadata) SELECT 'test.backup_event', '{}' FROM generate_series(1, 25)" >/dev/null
unset DATABASE_URL

TABLES="orgs users user_allowlist roles role_bindings sessions audit_events release_approvals oauth_login_states rate_limit_hits schema_migrations"
counts() { for t in $TABLES; do printf '%s=%s ' "$t" "$(q "$1" "SELECT count(*) FROM $t")"; done; }

# --- backup ---------------------------------------------------------------------------------------------
out="$(PGDATABASE=$SRC bash "$ROOT/deploy/backup.sh" 2>&1)"
file="$(ls "$BACKUP_DIR"/aidevteam-*.dump 2>/dev/null | head -1)"
if [ -n "$file" ] && [ -f "$file.sha256" ] && grep -q "backup ok" <<<"$out"; then ok "backup creates archive + checksum"; else ko "backup creates archive + checksum" "$out"; fi
[ "$(stat -c %a "$file")" = "600" ] && [ "$(stat -c %a "$BACKUP_DIR")" = "700" ] && ok "archive 600, directory 700" || ko "permissions" "$(ls -la "$BACKUP_DIR")"
[ ! -e "$file.partial" ] && ok "no partial file left behind" || ko "partial file left"
(cd "$BACKUP_DIR" && sha256sum -c "$(basename "$file").sha256" >/dev/null) && ok "checksum file verifies" || ko "checksum verify"

# --- audit anchor (P1-08F): best effort, never fails a backup ---------------------------------------------
[ -z "$(find "$BACKUP_DIR" -name '*.anchor.jsonl*')" ] && grep -q "WARNING: no audit anchor for this backup reason=no_seals" <<<"$out" \
  && ok "no seals: backup ok, warning, no anchor file" || ko "no seals: backup ok, warning, no anchor file" "$out"

# --- restore into an empty DB and compare ---------------------------------------------------------------
out="$(bash "$ROOT/deploy/restore.sh" --file "$file" --target-db $DST --yes 2>&1)"
grep -q "restore ok" <<<"$out" && ok "restore into empty DB" || ko "restore into empty DB" "$out"
src_counts="$(counts $SRC)"; dst_counts="$(counts $DST)"
[ "$src_counts" = "$dst_counts" ] && ok "row counts match for all tables" || ko "row counts" "src: $src_counts"$'\n'"dst: $dst_counts"
[ "$(q $DST "SELECT max(version) FROM schema_migrations")" = "$(q $SRC "SELECT max(version) FROM schema_migrations")" ] \
  && ok "schema version matches" || ko "schema version"
if q $DST "UPDATE audit_events SET action = 'tampered.event'" >/dev/null 2>&1; then ko "audit append-only trigger restored"; else ok "audit append-only trigger restored (UPDATE refused)"; fi
q $DST "SELECT 1 FROM role_bindings rb JOIN users u ON u.id = rb.user_id WHERE u.github_user_id = 900000001" | grep -q 1 \
  && ok "role binding restored" || ko "role binding restored"

# --- refusals -------------------------------------------------------------------------------------------
out="$(bash "$ROOT/deploy/restore.sh" --file "$file" --target-db $DST --yes 2>&1)"; rc=$?
[ $rc -ne 0 ] && grep -q "not empty" <<<"$out" && ok "refuses a non-empty target" || ko "refuses a non-empty target" "$out"
out="$(bash "$ROOT/deploy/restore.sh" --file "$file" --target-db $DST2 2>&1)"; rc=$?
[ $rc -ne 0 ] && grep -q -- "--yes" <<<"$out" && ok "requires --yes" || ko "requires --yes" "$out"
out="$(bash "$ROOT/deploy/restore.sh" --file "$file" --target-db "x; DROP DATABASE postgres" --yes 2>&1)"; rc=$?
[ $rc -ne 0 ] && grep -q "must match" <<<"$out" && ok "rejects injected target name" || ko "rejects injected target name" "$out"
cp "$file" "$TMP/aidevteam-20000101T000000Z.dump"; cp "$file.sha256" "$TMP/aidevteam-20000101T000000Z.dump.sha256"
printf 'x' >> "$TMP/aidevteam-20000101T000000Z.dump"
out="$(bash "$ROOT/deploy/restore.sh" --file "$TMP/aidevteam-20000101T000000Z.dump" --target-db $DST2 --yes 2>&1)"; rc=$?
[ $rc -ne 0 ] && grep -q "checksum mismatch" <<<"$out" && ok "refuses a modified archive" || ko "refuses a modified archive" "$out"
[ "$(q $DST2 "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'")" = "0" ] && ok "refused restore left target untouched" || ko "target untouched"
out="$(PGPASSWORD=should-not-be-used PGDATABASE=$SRC bash "$ROOT/deploy/backup.sh" 2>&1)"; rc=$?
[ $rc -ne 0 ] && grep -q "PGPASSWORD is not allowed" <<<"$out" && ! grep -q "should-not-be-used" <<<"$out" && ok "refuses PGPASSWORD without echoing it" || ko "refuses PGPASSWORD" "$out"

# --- client/server major version must match (CI regression: pg_dump 17+ archive not restorable into 16) ---
cat > "$TMP/fake_pg_dump" <<'FAKE'
#!/usr/bin/env bash
if [ "${1:-}" = "--version" ]; then echo "pg_dump (PostgreSQL) 99.1"; exit 0; fi
exec pg_dump "$@"
FAKE
chmod +x "$TMP/fake_pg_dump"
before="$(find "$BACKUP_DIR" -maxdepth 1 -name 'aidevteam-*.dump' | wc -l)"
out="$(PG_DUMP="$TMP/fake_pg_dump" PGDATABASE=$SRC bash "$ROOT/deploy/backup.sh" 2>&1)"; rc=$?
after="$(find "$BACKUP_DIR" -maxdepth 1 -name 'aidevteam-*.dump' | wc -l)"
[ $rc -ne 0 ] && grep -q "major version 99 != server major" <<<"$out" && [ "$before" = "$after" ] && ok "backup refuses a client of another major version" || ko "version guard (backup)" "$out"
cat > "$TMP/fake_pg_restore" <<'FAKE'
#!/usr/bin/env bash
if [ "${1:-}" = "--version" ]; then echo "pg_restore (PostgreSQL) 99.1"; exit 0; fi
exec pg_restore "$@"
FAKE
chmod +x "$TMP/fake_pg_restore"
out="$(PG_RESTORE="$TMP/fake_pg_restore" bash "$ROOT/deploy/restore.sh" --file "$file" --target-db $DST2 --yes 2>&1)"; rc=$?
[ $rc -ne 0 ] && grep -q "major version 99 != server major" <<<"$out" && ok "restore refuses a client of another major version" || ko "version guard (restore)" "$out"

# --- retention: keep newest BACKUP_KEEP, never touch other files ------------------------------------------
for s in 20260101T000000Z 20260102T000000Z 20260103T000000Z; do : > "$BACKUP_DIR/aidevteam-$s.dump"; : > "$BACKUP_DIR/aidevteam-$s.dump.sha256"; done
: > "$BACKUP_DIR/keep-me.txt"
sleep 1
PGDATABASE=$SRC bash "$ROOT/deploy/backup.sh" >/dev/null 2>&1
n="$(find "$BACKUP_DIR" -maxdepth 1 -name 'aidevteam-*.dump' | wc -l)"
[ "$n" = "3" ] && [ ! -e "$BACKUP_DIR/aidevteam-20260101T000000Z.dump" ] && [ ! -e "$BACKUP_DIR/aidevteam-20260101T000000Z.dump.sha256" ] && [ -e "$BACKUP_DIR/keep-me.txt" ] \
  && ok "retention keeps newest 3, removes old pairs, leaves other files" || ko "retention" "$(ls "$BACKUP_DIR")"

# --- audit anchor with seals (P1-08F) ---------------------------------------------------------------------
src_url="postgres://${PGUSER:-postgres}@${PGHOST}:${PGPORT:-5432}/$SRC"
DATABASE_URL="$src_url" node -e '
  const { createPool, sealAuditTables } = require(process.argv[1]);
  const pool = createPool(process.env.DATABASE_URL);
  sealAuditTables(pool).then(() => pool.end()).catch((e) => { console.error(e.message); process.exit(1); });
' "$DB_CLI/index.js" || ko "sealing the source"
A="$TMP/anchor"; mkdir -p "$A"
backup_to_a() { env BACKUP_DIR="$A" PGDATABASE=$SRC "$@" bash "$ROOT/deploy/backup.sh" 2>&1; }
out="$(backup_to_a)"; rc=$?
af="$(find "$A" -maxdepth 1 -name 'aidevteam-*.anchor.jsonl')"
df="$(find "$A" -maxdepth 1 -name 'aidevteam-*.dump')"
[ $rc -eq 0 ] && [ -n "$af" ] && [ "${af%.anchor.jsonl}" = "${df%.dump}" ] && grep -q "audit anchor ok anchor=$(basename "$af") seq=" <<<"$out" \
  && ok "anchor file next to the dump, same timestamp" || ko "anchor file next to the dump" "$out"
DATABASE_URL="$src_url" node "$DB_CLI/admin-cli.js" audit seal head > "$TMP/head.jsonl"
[ -s "$TMP/head.jsonl" ] && cmp -s "$af" "$TMP/head.jsonl" && ok "anchor is byte-identical to 'audit seal head'" || ko "anchor equals audit seal head" "$(cat "$af" "$TMP/head.jsonl")"
[ "$(stat -c %a "$af")" = "600" ] && (cd "$A" && sha256sum -c --quiet "$(basename "$af").sha256") && ok "anchor 600, checksum verifies" || ko "anchor mode or checksum"
# release.sh takes the first file= and sha256= of this output.
[[ "$out" =~ file=([^[:space:]]+) ]] && [ "${BASH_REMATCH[1]}" = "$(basename "$df")" ] && [[ "$out" =~ sha256=([0-9a-f]{64}) ]] && [ "${BASH_REMATCH[1]}" = "$(awk '{print $1}' "$df.sha256")" ] \
  && ok "first file= and sha256= still describe the dump" || ko "output contract with release.sh" "$out"
bash "$ROOT/deploy/restore.sh" --file "$df" --target-db $DST2 --yes >/dev/null 2>&1
out="$(DATABASE_URL="${src_url%/*}/$DST2" node "$DB_CLI/admin-cli.js" audit seal verify --anchor "$af")"; rc=$?
[ $rc -eq 0 ] && grep -q "anchor=matched matched=1" <<<"$out" && ok "restored dump matches its own anchor" || ko "restored dump matches its own anchor" "$out"

# A seal committed while the dump is being prepared must not leave an anchor the dump does not contain.
cat > "$TMP/sealing_pg_dump" <<'FAKE'
#!/usr/bin/env bash
[ "${1:-}" = "--version" ] || psql -w -X -q -c "INSERT INTO audit_seals SELECT seq + 1, seal_digest, source, covered, row_ids, row_count, max_id, snap_xmin, snap_xmax, seal_xid, canon_version, rows_digest, 'sha256:' || repeat('e', 64), sealed_at FROM audit_seals ORDER BY seq DESC LIMIT 1"
exec pg_dump "$@"
FAKE
chmod +x "$TMP/sealing_pg_dump"
rm -rf "$A"
seq_before="$(q $SRC "SELECT max(seq) FROM audit_seals")"
out="$(backup_to_a PG_DUMP="$TMP/sealing_pg_dump")"
grep -q "\"seq\":\"$seq_before\"" "$A"/*.anchor.jsonl && [ "$(q $SRC "SELECT max(seq) FROM audit_seals")" = "$((seq_before + 1))" ] \
  && ok "anchor is taken before the dump" || ko "anchor is taken before the dump" "$out"

# Same second, anchor already there: kept as it is.
mkdir -p "$TMP/fixed"
cat > "$TMP/fixed/date" <<'FAKE'
#!/usr/bin/env bash
case "$*" in *%Y%m%dT%H%M%SZ*) echo 20260505T000000Z ;; *) exec /usr/bin/date "$@" ;; esac
FAKE
chmod +x "$TMP/fixed/date"
rm -rf "$A"; mkdir -p "$A"; echo "older anchor" > "$A/aidevteam-20260505T000000Z.anchor.jsonl"
out="$(backup_to_a PATH="$TMP/fixed:$PATH")"; rc=$?
[ $rc -eq 0 ] && [ -f "$A/aidevteam-20260505T000000Z.dump" ] && [ "$(cat "$A/aidevteam-20260505T000000Z.anchor.jsonl")" = "older anchor" ] \
  && [ ! -e "$A/aidevteam-20260505T000000Z.anchor.jsonl.sha256" ] && grep -q "reason=already_exists" <<<"$out" \
  && ok "an existing anchor is never overwritten" || ko "an existing anchor is never overwritten" "$out"

# Dump retention leaves anchors alone.
rm -rf "$A"; mkdir -p "$A"
for s in 20260101T000000Z 20260102T000000Z; do echo a > "$A/aidevteam-$s.anchor.jsonl"; : > "$A/aidevteam-$s.dump"; : > "$A/aidevteam-$s.dump.sha256"; done
backup_to_a BACKUP_KEEP=1 >/dev/null
[ "$(find "$A" -name '*.dump' | wc -l)" = "1" ] && [ "$(find "$A" -name '*.anchor.jsonl' | wc -l)" = "3" ] && ok "retention never removes anchors" || ko "retention never removes anchors" "$(ls "$A")"

# Any failure to read an anchor: warning, exit 0, dump present.
cat > "$TMP/broken_psql" <<'FAKE'
#!/usr/bin/env bash
case "$*" in *"FROM audit_seals"*) [ "$FAKE_MODE" = garbage ] && { echo '{"format":"x"}'; exit 0; }; echo "psql: fake failure" >&2; exit 2 ;; esac
exec psql "$@"
FAKE
chmod +x "$TMP/broken_psql"
expect_skip() { # reason, env...
  local reason="$1"; shift
  rm -rf "$A"; out="$(backup_to_a "$@")"; rc=$?
  [ $rc -eq 0 ] && grep -q "WARNING: no audit anchor for this backup reason=$reason" <<<"$out" && [ -n "$(find "$A" -name '*.dump.sha256')" ] && [ -z "$(find "$A" -name '*.anchor.jsonl*')" ] \
    && ok "backup survives anchor reason=$reason" || ko "backup survives anchor reason=$reason (rc=$rc)" "$out"
}
expect_skip query_failed PSQL="$TMP/broken_psql" FAKE_MODE=fail
expect_skip unexpected_output PSQL="$TMP/broken_psql" FAKE_MODE=garbage
q $SRC "ALTER TABLE audit_seals RENAME TO audit_seals_hidden"
expect_skip table_absent
q $SRC "ALTER TABLE audit_seals_hidden RENAME TO audit_seals"

# --- no credentials in the scripts' argv ----------------------------------------------------------------
if grep -nE -- '--password|PGPASSWORD=|://[^ ]*:[^ ]*@' "$ROOT/deploy/backup.sh" "$ROOT/deploy/restore.sh" | grep -v 'die\|#' ; then ko "no credentials passed on the command line"; else ok "no credentials passed on the command line"; fi

echo "---"; echo "passed=$pass failed=$fail"
[ "$fail" -eq 0 ]
