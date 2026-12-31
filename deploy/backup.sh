#!/usr/bin/env bash
# backup.sh — logical backup of the Control Center database (P1-11). Run BY AN OPERATOR (or a cron job the
# operator sets up); this repository does not schedule anything on real servers.
#
# Connection: standard libpq environment variables — PGHOST, PGPORT, PGUSER, PGDATABASE.
# Password: ONLY via a password file (PGPASSFILE or ~/.pgpass, mode 600). The password is never passed on the
# command line (visible in `ps`) and PGPASSWORD is refused.
#
# Output: $BACKUP_DIR/aidevteam-<UTC timestamp>.dump (pg_dump custom format, mode 600) + .sha256 file.
# The archive is verified readable (pg_restore --list) before it is published. Keeps the newest $BACKUP_KEEP.
#
# P1-08F: also writes aidevteam-<UTC timestamp>.anchor.jsonl (+ .sha256), the newest audit seal of this database, for
# backup-offsite-encrypt.sh to publish. Best effort: without an anchor the script prints a WARNING and still exits 0.
# Anchors are about 200 bytes and are never deleted or overwritten. See docs/operations/AUDIT_SEAL.md.
#
# Env: BACKUP_DIR (default /var/backups/aidevteam), BACKUP_KEEP (default 14), PG_DUMP / PG_RESTORE (binaries).
# Flags verified against `pg_dump --help` / `pg_restore --help` of PostgreSQL 16.15 (26/11/2026).

set -euo pipefail
umask 077

BACKUP_DIR="${BACKUP_DIR:-/var/backups/aidevteam}"
BACKUP_KEEP="${BACKUP_KEEP:-14}"
PG_DUMP="${PG_DUMP:-pg_dump}"
PG_RESTORE="${PG_RESTORE:-pg_restore}"
PSQL="${PSQL:-psql}"
NAME_RE='^aidevteam-[0-9]{8}T[0-9]{6}Z\.dump$'

die() { echo "ERROR: $*" >&2; exit 2; }
log() { echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $*"; }

[ $# -eq 0 ] || die "backup.sh takes no arguments (configure via environment)"
[ -z "${PGPASSWORD:-}" ] || die "PGPASSWORD is not allowed; use a password file (PGPASSFILE or ~/.pgpass, mode 600)"
[ -n "${PGDATABASE:-}" ] || die "PGDATABASE is required"
[ -n "${PGHOST:-}" ] || die "PGHOST is required"
[[ "$BACKUP_KEEP" =~ ^[1-9][0-9]{0,3}$ ]] || die "BACKUP_KEEP must be a positive integer"
command -v "$PG_DUMP" >/dev/null || die "pg_dump not found"
command -v "$PG_RESTORE" >/dev/null || die "pg_restore not found"
command -v "$PSQL" >/dev/null || die "psql not found"

# Client tools must be the SAME major version as the server: a newer pg_dump writes settings the older server
# rejects on restore (seen in CI: pg_dump 17+ emits "SET transaction_timeout", unknown to PostgreSQL 16).
major_of() { "$1" --version | head -1 | sed -nE 's/^[^0-9]*([0-9]+).*/\1/p'; }
server_major="$("$PSQL" -w -X -q -A -t -c "SELECT current_setting('server_version_num')::int / 10000")" || die "cannot connect to the database"
for tool in "$PG_DUMP" "$PG_RESTORE"; do
  client_major="$(major_of "$tool")"
  [ "$client_major" = "$server_major" ] || die "$(basename "$tool") major version $client_major != server major $server_major; use the matching client (e.g. /usr/lib/postgresql/$server_major/bin)"
done

# Same line as `admin audit seal head` (readAuditSealHead + formatAnchorLine in packages/db/src/audit-seal-verify.ts).
ANCHOR_SQL="$(cat <<'SQL'
SELECT format('{"format":"aidevteam.audit-anchor.v1","seq":"%s","seal_digest":"%s","sealed_at":"%s","row_count":"%s"}',
              seq, seal_digest, to_char(sealed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), row_count)
  FROM audit_seals ORDER BY seq DESC LIMIT 1
SQL
)"
ANCHOR_RE='^\{"format":"aidevteam\.audit-anchor\.v1","seq":"([1-9][0-9]{0,18})","seal_digest":"(sha256:[0-9a-f]{64})","sealed_at":"[0-9]{4,}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z","row_count":"[1-9][0-9]{0,3}"\}$'
anchor_line=""
anchor_problem=""

anchor_query() { PGCONNECT_TIMEOUT=10 "$PSQL" -w -X -q -A -t -c "SET statement_timeout = '30s'" -c "$1"; }

# Sets anchor_line, or anchor_problem. Never fails.
read_anchor() {
  local present
  present="$(anchor_query "SELECT to_regclass('audit_seals') IS NOT NULL")" || { anchor_problem=query_failed; return 0; }
  [ "$present" = "t" ] || { anchor_problem=table_absent; return 0; }
  anchor_line="$(anchor_query "$ANCHOR_SQL")" || { anchor_problem=query_failed; return 0; }
  if [ -z "$anchor_line" ]; then
    anchor_problem="no_seals (is AUDIT_SEAL_ENABLED on?)"
  elif ! [[ "$anchor_line" =~ $ANCHOR_RE ]]; then
    anchor_problem=unexpected_output
  fi
}

# release.sh reads the first "file=" and "sha256=" of our output as the dump, so the lines below avoid both.
write_anchor() {
  local path="$BACKUP_DIR/$1" digest
  if [ -e "$path" ]; then anchor_problem=already_exists; return 0; fi
  # noclobber opens with O_EXCL: an anchor that appears in between is not overwritten either.
  if ! (set -o noclobber; printf '%s\n' "$anchor_line" > "$path") 2>/dev/null; then
    anchor_problem=write_failed
    return 0
  fi
  if ! { digest="$(sha256sum "$path" | awk '{print $1}')" && printf '%s  %s\n' "$digest" "$1" > "$path.sha256"; }; then
    rm -f -- "$path.sha256"
    anchor_problem=checksum_not_written
    return 0
  fi
  [[ "$anchor_line" =~ $ANCHOR_RE ]] && log "audit anchor ok anchor=$1 seq=${BASH_REMATCH[1]} seal_digest=${BASH_REMATCH[2]}"
}

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
name="aidevteam-${stamp}.dump"
final="$BACKUP_DIR/$name"
tmp="$final.partial"
[ ! -e "$final" ] || die "backup $name already exists"
trap 'rm -f "$tmp"' EXIT

# Before the dump, so that the dump always contains the anchored seal.
read_anchor

# -w: never prompt (fail instead of hanging); -Fc: custom format (compressed, selective restore possible).
"$PG_DUMP" -w -Fc -f "$tmp"
# The archive must be readable before we call it a backup.
"$PG_RESTORE" --list "$tmp" >/dev/null
sum="$(sha256sum "$tmp" | awk '{print $1}')"
chmod 600 "$tmp"
mv "$tmp" "$final"
printf '%s  %s\n' "$sum" "$name" > "$final.sha256"
chmod 600 "$final.sha256"
trap - EXIT
log "backup ok file=$name bytes=$(stat -c %s "$final") sha256=$sum"

[ -n "$anchor_problem" ] || write_anchor "aidevteam-${stamp}.anchor.jsonl"
[ -z "$anchor_problem" ] || log "WARNING: no audit anchor for this backup reason=$anchor_problem"

# Retention: only files that match our exact naming pattern are ever deleted.
mapfile -t backups < <(find "$BACKUP_DIR" -maxdepth 1 -type f -printf '%f\n' | grep -E "$NAME_RE" | sort -r)
if [ "${#backups[@]}" -gt "$BACKUP_KEEP" ]; then
  for old in "${backups[@]:$BACKUP_KEEP}"; do
    rm -f -- "$BACKUP_DIR/$old" "$BACKUP_DIR/$old.sha256"
    log "retention removed file=$old"
  done
fi
