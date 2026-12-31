#!/usr/bin/env bash
# Tests for deploy/backup-offsite-encrypt.sh (R-33 / OPS-02). No database and no real age needed: a fake `age`
# binary stands in (it base64-encodes its input behind an age-like header). If a real `age` + `age-keygen` is on
# PATH, one extra round-trip test encrypts and decrypts for real. All data is fake.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SCRIPT="$ROOT/deploy/backup-offsite-encrypt.sh"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT

pass=0; fail=0
ok()   { echo "PASS  $1"; pass=$((pass + 1)); }
bad()  { echo "FAIL  $1"; [ -n "${2:-}" ] && echo "$2" | sed 's/^/      /'; fail=$((fail + 1)); }

# Fake age: `age -R <file> -o <out> <in>` → header + base64(in).
mkdir -p "$TMP/bin"
cat > "$TMP/bin/fake-age" <<'EOF'
#!/usr/bin/env bash
set -eu
out=""; in=""
while [ $# -gt 0 ]; do
  case "$1" in
    -R) shift 2 ;;
    -o) out="$2"; shift 2 ;;
    *) in="$1"; shift ;;
  esac
done
{ printf 'age-encryption.org/v1\n'; base64 < "$in"; } > "$out"
EOF
# Broken age: copies plaintext through (must be refused).
cat > "$TMP/bin/broken-age" <<'EOF'
#!/usr/bin/env bash
set -eu
out=""; in=""
while [ $# -gt 0 ]; do
  case "$1" in -R) shift 2 ;; -o) out="$2"; shift 2 ;; *) in="$1"; shift ;; esac
done
cp "$in" "$out"
EOF
chmod +x "$TMP/bin/fake-age" "$TMP/bin/broken-age"

RECIP="$TMP/recipients.txt"
printf '# test recipient (fake)\nage1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq\n' > "$RECIP"

make_dump() { # dir, stamp
  local f="$1/aidevteam-$2.dump"
  printf 'PGDMP fake dump %s\n' "$2" > "$f"
  printf '%s  %s\n' "$(sha256sum "$f" | awk '{print $1}')" "aidevteam-$2.dump" > "$f.sha256"
}

run() { # extra env assignments..., then runs script; prints output, returns exit
  env BACKUP_DIR="$B" OFFSITE_DIR="$O" AGE_RECIPIENTS_FILE="$RECIP" OFFSITE_GROUP="" AGE="$TMP/bin/fake-age" "$@" bash "$SCRIPT" 2>&1
}

# 1. Encrypts new dumps, writes checksum, no plaintext in offsite dir.
B="$TMP/b1"; O="$TMP/o1"; mkdir -p "$B"
make_dump "$B" 20261201T193000Z; make_dump "$B" 20261202T193000Z
out="$(run)"; code=$?
if [ $code -eq 0 ] && [ -f "$O/aidevteam-20261201T193000Z.dump.age" ] && [ -f "$O/aidevteam-20261202T193000Z.dump.age.sha256" ]; then ok "encrypts new dumps with checksum"; else bad "encrypts new dumps with checksum" "$out"; fi
if ! grep -rqs 'PGDMP' "$O"; then ok "offsite dir holds no plaintext"; else bad "offsite dir holds no plaintext"; fi
if (cd "$O" && sha256sum -c --quiet aidevteam-20261201T193000Z.dump.age.sha256); then ok "offsite checksum verifies"; else bad "offsite checksum verifies"; fi
if ! find "$O" -name '*.partial' | grep -q .; then ok "no partial files left"; else bad "no partial files left"; fi
mode="$(stat -c %a "$O/aidevteam-20261201T193000Z.dump.age")"
if [ "$mode" = "600" ] || [ "$(uname -o 2>/dev/null)" = "Msys" ]; then ok "file mode 600 without group"; else bad "file mode 600 without group (got $mode)"; fi

# 2. Idempotent: second run encrypts nothing new.
out="$(run)"; code=$?
if [ $code -eq 0 ] && grep -q 'encrypted=0' <<<"$out"; then ok "second run is idempotent"; else bad "second run is idempotent" "$out"; fi

# 3. Checksum mismatch refused.
B="$TMP/b3"; O="$TMP/o3"; mkdir -p "$B"
make_dump "$B" 20261203T193000Z; echo tamper >> "$B/aidevteam-20261203T193000Z.dump"
out="$(run)"; code=$?
if [ $code -eq 2 ] && grep -q 'checksum mismatch' <<<"$out" && [ ! -e "$O/aidevteam-20261203T193000Z.dump.age" ]; then ok "refuses tampered dump"; else bad "refuses tampered dump" "$out"; fi

# 4. Private key in recipients file refused.
B="$TMP/b4"; O="$TMP/o4"; mkdir -p "$B"; make_dump "$B" 20261204T193000Z
printf 'AGE-SECRET-KEY-1%s\n' "$(printf 'Q%.0s' {1..58})" > "$TMP/priv.txt"  # fake key, built at runtime
out="$(env BACKUP_DIR="$B" OFFSITE_DIR="$O" AGE_RECIPIENTS_FILE="$TMP/priv.txt" OFFSITE_GROUP="" AGE="$TMP/bin/fake-age" bash "$SCRIPT" 2>&1)"; code=$?
if [ $code -eq 2 ] && grep -q 'contains a private key' <<<"$out"; then ok "refuses private key in recipients"; else bad "refuses private key in recipients" "$out"; fi

# 5. Garbage in recipients file refused.
printf 'age1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq\nssh-rsa AAAA fake\n' > "$TMP/mixed.txt"
out="$(env BACKUP_DIR="$B" OFFSITE_DIR="$O" AGE_RECIPIENTS_FILE="$TMP/mixed.txt" OFFSITE_GROUP="" AGE="$TMP/bin/fake-age" bash "$SCRIPT" 2>&1)"; code=$?
if [ $code -eq 2 ] && grep -q 'only comments and age1' <<<"$out"; then ok "refuses non-age lines in recipients"; else bad "refuses non-age lines in recipients" "$out"; fi

# 6. Output that still looks like plaintext refused.
out="$(env BACKUP_DIR="$B" OFFSITE_DIR="$O" AGE_RECIPIENTS_FILE="$RECIP" OFFSITE_GROUP="" AGE="$TMP/bin/broken-age" bash "$SCRIPT" 2>&1)"; code=$?
if [ $code -eq 2 ] && grep -q 'looks unencrypted' <<<"$out" && [ ! -e "$O/aidevteam-20261204T193000Z.dump.age" ]; then ok "refuses unencrypted output"; else bad "refuses unencrypted output" "$out"; fi

# 7. Retention keeps newest N and only touches our pattern.
B="$TMP/b7"; O="$TMP/o7"; mkdir -p "$B" "$O"
for d in 01 02 03 04; do make_dump "$B" "202612${d}T193000Z"; done
echo keep-me > "$O/notes.txt"
out="$(run OFFSITE_KEEP=2)"; code=$?
n="$(find "$O" -name '*.dump.age' | wc -l | tr -d ' ')"
if [ $code -eq 0 ] && [ "$n" = "2" ] && [ -f "$O/aidevteam-20261204T193000Z.dump.age" ] && [ -f "$O/notes.txt" ]; then ok "retention keeps newest N, ignores other files"; else bad "retention keeps newest N, ignores other files (n=$n)" "$out"; fi

# 8. Argument and config validation.
out="$(run OFFSITE_KEEP=0)"; code=$?
if [ $code -eq 2 ] && grep -q 'OFFSITE_KEEP' <<<"$out"; then ok "rejects OFFSITE_KEEP=0"; else bad "rejects OFFSITE_KEEP=0" "$out"; fi
out="$(env BACKUP_DIR="$B" OFFSITE_DIR="$O" AGE_RECIPIENTS_FILE="$RECIP" OFFSITE_GROUP="" AGE="$TMP/bin/fake-age" bash "$SCRIPT" extra 2>&1)"; code=$?
if [ $code -eq 2 ] && grep -q 'takes no arguments' <<<"$out"; then ok "rejects arguments"; else bad "rejects arguments" "$out"; fi
out="$(run AGE=/nonexistent/age)"; code=$?
if [ $code -eq 2 ] && grep -q 'age not found' <<<"$out"; then ok "requires age binary"; else bad "requires age binary" "$out"; fi

# 8b. P1-08F: audit anchors travel with the backups.
make_anchor() { # dir, stamp, seq
  local n="aidevteam-$2.anchor.jsonl"
  printf '{"format":"aidevteam.audit-anchor.v1","seq":"%s","seal_digest":"sha256:%064d","sealed_at":"2026-12-10T19:30:00.000000Z","row_count":"1"}\n' "$3" "$3" > "$1/$n"
  printf '%s  %s\n' "$(sha256sum "$1/$n" | awk '{print $1}')" "$n" > "$1/$n.sha256"
}
B="$TMP/b8"; O="$TMP/o8"; mkdir -p "$B"
for d in 10 11 12; do make_dump "$B" "202612${d}T193000Z"; make_anchor "$B" "202612${d}T193000Z" "$d"; done
out="$(run OFFSITE_KEEP=1)"; code=$?
n="$(find "$O" -name '*.anchor.jsonl.age' | wc -l | tr -d ' ')"
if [ $code -eq 0 ] && [ "$n" = "3" ] && (cd "$O" && sha256sum -c --quiet ./*.anchor.jsonl.age.sha256) && ! grep -rqs 'audit-anchor' "$O"; then ok "encrypts anchors with checksum"; else bad "encrypts anchors with checksum (n=$n)" "$out"; fi
if [ "$(find "$O" -name '*.dump.age' | wc -l | tr -d ' ')" = "1" ] && [ -f "$O/aidevteam-20261210T193000Z.anchor.jsonl.age" ]; then ok "dump retention never removes anchors"; else bad "dump retention never removes anchors" "$out"; fi
if grep -q 'offsite done encrypted=3 kept=1 anchors=3' <<<"$out"; then ok "summary counts dumps and anchors apart"; else bad "summary counts dumps and anchors apart" "$out"; fi
before="$(sha256sum "$O/aidevteam-20261210T193000Z.anchor.jsonl.age")"
make_anchor "$B" 20261210T193000Z 99
out="$(run OFFSITE_KEEP=1)"; code=$?
if [ $code -eq 0 ] && grep -q 'anchors=0' <<<"$out" && [ "$before" = "$(sha256sum "$O/aidevteam-20261210T193000Z.anchor.jsonl.age")" ]; then ok "a published anchor is never replaced"; else bad "a published anchor is never replaced" "$out"; fi

# A bad anchor is reported, but the dumps and the other anchors still go out.
B="$TMP/b8b"; O="$TMP/o8b"; mkdir -p "$B"
make_dump "$B" 20261213T193000Z
make_anchor "$B" 20261213T193000Z 13; echo '{}' >> "$B/aidevteam-20261213T193000Z.anchor.jsonl"
make_anchor "$B" 20261214T193000Z 14
out="$(run)"; code=$?
if [ $code -eq 2 ] && grep -q 'checksum mismatch for aidevteam-20261213T193000Z.anchor.jsonl' <<<"$out" && [ -f "$O/aidevteam-20261213T193000Z.dump.age" ] \
  && [ -f "$O/aidevteam-20261214T193000Z.anchor.jsonl.age" ] && [ ! -e "$O/aidevteam-20261213T193000Z.anchor.jsonl.age" ]; then ok "tampered anchor refused without holding back dumps"; else bad "tampered anchor refused without holding back dumps (code=$code)" "$out"; fi
B="$TMP/b8c"; O="$TMP/o8c"; mkdir -p "$B"; make_anchor "$B" 20261215T193000Z 15
out="$(run AGE="$TMP/bin/broken-age")"; code=$?
if [ $code -eq 2 ] && grep -q 'looks unencrypted' <<<"$out" && ! find "$O" -name '*anchor*' | grep -q .; then ok "refuses an unencrypted anchor"; else bad "refuses an unencrypted anchor (code=$code)" "$out"; fi

# 9. Optional real round trip.
if command -v age >/dev/null && command -v age-keygen >/dev/null; then
  B="$TMP/b9"; O="$TMP/o9"; mkdir -p "$B"; make_dump "$B" 20261205T193000Z
  age-keygen -o "$TMP/id.txt" 2>/dev/null
  age-keygen -y "$TMP/id.txt" > "$TMP/real-recip.txt"
  out="$(env BACKUP_DIR="$B" OFFSITE_DIR="$O" AGE_RECIPIENTS_FILE="$TMP/real-recip.txt" OFFSITE_GROUP="" AGE=age bash "$SCRIPT" 2>&1)"; code=$?
  if [ $code -eq 0 ] && age -d -i "$TMP/id.txt" "$O/aidevteam-20261205T193000Z.dump.age" | cmp -s - "$B/aidevteam-20261205T193000Z.dump"; then ok "real age round trip"; else bad "real age round trip" "$out"; fi
else
  echo "SKIP  real age round trip (age not installed)"
fi

echo "offsite-encrypt tests: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
