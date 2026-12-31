#!/usr/bin/env bash
# backup-offsite-encrypt.sh — R-33 / OPS-02: encrypt finished backups for the off-VPS copy.
# Run BY AN OPERATOR on the production VPS (cron, right after deploy/backup.sh). This repository does not
# schedule anything on real servers.
#
# For every backup produced by deploy/backup.sh ($BACKUP_DIR/aidevteam-<UTC>.dump + .sha256) that has no
# encrypted copy yet, this script:
#   1. verifies the plaintext dump against its .sha256 file;
#   2. encrypts it with age to $OFFSITE_DIR/<name>.age using ONLY public recipients (AGE_RECIPIENTS_FILE);
#   3. writes <name>.age.sha256 so the puller can verify the transfer;
#   4. keeps the newest $OFFSITE_KEEP encrypted copies.
# P1-08F: audit anchors ($BACKUP_DIR/aidevteam-<UTC>.anchor.jsonl + .sha256) are published the same way, after the
# dumps, and are never removed. A bad anchor makes the run exit 2 without holding back dumps or other anchors.
# The off-VPS puller (a dedicated SSH user in group $OFFSITE_GROUP) can read ONLY $OFFSITE_DIR, i.e. ciphertext.
# The age private key never lives on the VPS or in the repository; the Owner keeps it offline.
#
# Env: BACKUP_DIR (default /var/backups/aidevteam), OFFSITE_DIR (default /var/backups/aidevteam-offsite),
#      AGE_RECIPIENTS_FILE (default /etc/aidevteam/backup-age-recipients.txt), OFFSITE_KEEP (default 14),
#      OFFSITE_GROUP (default aidevteam-offsite; empty = do not chgrp), AGE (binary, default age).
# age flags used: -R <recipients file>, -o <output>. Checked against the age README (filippo.io/age, v1.x);
# confirm with `age --help` on the VPS before enabling the cron (UNVERIFIED on the VPS until run).

set -euo pipefail
umask 077

BACKUP_DIR="${BACKUP_DIR:-/var/backups/aidevteam}"
OFFSITE_DIR="${OFFSITE_DIR:-/var/backups/aidevteam-offsite}"
AGE_RECIPIENTS_FILE="${AGE_RECIPIENTS_FILE:-/etc/aidevteam/backup-age-recipients.txt}"
OFFSITE_KEEP="${OFFSITE_KEEP:-14}"
OFFSITE_GROUP="${OFFSITE_GROUP-aidevteam-offsite}"
AGE="${AGE:-age}"
NAME_RE='^aidevteam-[0-9]{8}T[0-9]{6}Z\.dump$'
ANCHOR_RE='^aidevteam-[0-9]{8}T[0-9]{6}Z\.anchor\.jsonl$'
ENC_RE='^aidevteam-[0-9]{8}T[0-9]{6}Z\.dump\.age$'

die() { echo "ERROR: $*" >&2; exit 2; }
log() { echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $*"; }

[ $# -eq 0 ] || die "backup-offsite-encrypt.sh takes no arguments (configure via environment)"
[[ "$OFFSITE_KEEP" =~ ^[1-9][0-9]{0,3}$ ]] || die "OFFSITE_KEEP must be a positive integer"
command -v "$AGE" >/dev/null || die "age not found (install the 'age' package)"
[ -d "$BACKUP_DIR" ] || die "BACKUP_DIR $BACKUP_DIR does not exist"
[ -f "$AGE_RECIPIENTS_FILE" ] || die "AGE_RECIPIENTS_FILE $AGE_RECIPIENTS_FILE not found"
# A private key here would defeat the design (anyone with VPS access could decrypt the off-site copies).
if grep -q 'AGE-SECRET-KEY' "$AGE_RECIPIENTS_FILE"; then
  die "AGE_RECIPIENTS_FILE contains a private key; it must contain only public recipients (age1...)"
fi
grep -Eq '^age1[0-9a-z]{20,}$' "$AGE_RECIPIENTS_FILE" || die "AGE_RECIPIENTS_FILE has no age1... public recipient"
if grep -Ev '^(#.*|age1[0-9a-z]{20,}|[[:space:]]*)$' "$AGE_RECIPIENTS_FILE" | grep -q .; then
  die "AGE_RECIPIENTS_FILE may contain only comments and age1... recipients"
fi

mkdir -p "$OFFSITE_DIR"
if [ -n "$OFFSITE_GROUP" ]; then
  chgrp "$OFFSITE_GROUP" "$OFFSITE_DIR" || die "cannot chgrp $OFFSITE_DIR to $OFFSITE_GROUP"
  chmod 750 "$OFFSITE_DIR"
else
  chmod 700 "$OFFSITE_DIR"
fi

publish_mode=600
[ -z "$OFFSITE_GROUP" ] || publish_mode=640

encrypted=0
tmp=""
trap '[ -z "$tmp" ] || rm -f "$tmp"' EXIT
problem() { echo "ERROR: $*" >&2; return 1; }

# publish_encrypted <file name in BACKUP_DIR>: returns 1 when it was not published. Callers test the result, which turns
# set -e off in here, so every step checks its own result.
publish_encrypted() {
  local name="$1" out="$OFFSITE_DIR/$1.age" src="$BACKUP_DIR/$1" want got sum
  [ ! -e "$out" ] || return 0
  [ -f "$src.sha256" ] || { log "skip file=$name reason=missing_sha256"; return 0; }
  want="$(awk '{print $1}' "$src.sha256")" || return 1
  got="$(sha256sum "$src" | awk '{print $1}')" || return 1
  [ "$want" = "$got" ] || { problem "checksum mismatch for $name; refusing to publish an off-site copy"; return 1; }

  tmp="$out.partial"
  "$AGE" -R "$AGE_RECIPIENTS_FILE" -o "$tmp" "$src" || { problem "age failed for $name"; return 1; }
  [ -s "$tmp" ] || { problem "age produced an empty file for $name"; return 1; }
  # Never publish something that still starts like the plaintext (a pg_dump header or an anchor line).
  if head -c 5 "$tmp" | grep -q 'PGDMP' || cmp -s <(head -c 5 "$tmp") <(head -c 5 "$src"); then
    problem "output for $name looks unencrypted; refusing to publish"
    return 1
  fi
  sum="$(sha256sum "$tmp" | awk '{print $1}')" || return 1
  chmod "$publish_mode" "$tmp" || return 1
  [ -z "$OFFSITE_GROUP" ] || chgrp "$OFFSITE_GROUP" "$tmp" || return 1
  mv "$tmp" "$out" || return 1
  tmp=""
  printf '%s  %s\n' "$sum" "$name.age" > "$out.sha256" || return 1
  chmod "$publish_mode" "$out.sha256" || return 1
  [ -z "$OFFSITE_GROUP" ] || chgrp "$OFFSITE_GROUP" "$out.sha256" || return 1
  encrypted=$((encrypted + 1))
  log "offsite encrypted file=$name.age bytes=$(stat -c %s "$out") sha256=$sum"
}

mapfile -t dumps < <(find "$BACKUP_DIR" -maxdepth 1 -type f -printf '%f\n' | grep -E "$NAME_RE" | sort)
for name in "${dumps[@]}"; do
  publish_encrypted "$name" || exit 2
done
encrypted_dumps=$encrypted

# Retention: only files that match our exact naming pattern are ever deleted.
mapfile -t copies < <(find "$OFFSITE_DIR" -maxdepth 1 -type f -printf '%f\n' | grep -E "$ENC_RE" | sort -r)
if [ "${#copies[@]}" -gt "$OFFSITE_KEEP" ]; then
  for old in "${copies[@]:$OFFSITE_KEEP}"; do
    rm -f -- "$OFFSITE_DIR/$old" "$OFFSITE_DIR/$old.sha256"
    log "offsite retention removed file=$old"
  done
fi

anchor_failed=0
encrypted=0
mapfile -t anchors < <(find "$BACKUP_DIR" -maxdepth 1 -type f -printf '%f\n' | grep -E "$ANCHOR_RE" | sort)
for name in "${anchors[@]}"; do
  if ! publish_encrypted "$name"; then
    anchor_failed=1
    [ -z "$tmp" ] || rm -f "$tmp"
    tmp=""
  fi
done

log "offsite done encrypted=$encrypted_dumps kept=$(find "$OFFSITE_DIR" -maxdepth 1 -type f -printf '%f\n' | grep -cE "$ENC_RE" || true) anchors=$encrypted"
[ "$anchor_failed" -eq 0 ] || die "one or more audit anchors were not published (see above)"
