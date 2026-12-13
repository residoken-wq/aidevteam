#!/usr/bin/env bash
# Tests for deploy/runner/preflight.sh (D6-6). Fake docker, curl and stat on PATH: no daemon, root or network.
# Test data is fake ("example-org", control-center.example.invalid).
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SCRIPT="$ROOT/deploy/runner/preflight.sh"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
BIN="$TMP/bin"; mkdir -p "$BIN"
export RUNNER_HOME="$TMP/opt" RUNNER_ETC="$TMP/etc" RUNNER_USER="aidevrunner"
export DOCKER_LOG="$TMP/docker.log"

IMG="ghcr.io/example-org/aidevteam-runner@sha256:$(printf 'b%.0s' {1..64})"
URL="https://control-center.example.invalid"
MARKER="fake_worker_token_value_do_not_print_0123456789"

# ---------- fakes ----------
cat > "$BIN/docker" <<'EOF'
#!/usr/bin/env bash
echo "$*" >> "$DOCKER_LOG"
if [ "$1" = "info" ]; then
  case "$3" in
    *Runtimes*) if [ -n "${FAKE_RUNTIMES+x}" ]; then echo "$FAKE_RUNTIMES"; else echo '{"runc":{},"runsc":{}}'; fi ;;
    *SecurityOptions*) if [ -n "${FAKE_SECOPTS+x}" ]; then echo "$FAKE_SECOPTS"; else echo '["name=seccomp,profile=builtin","name=userns"]'; fi ;;
  esac
  exit 0
fi
if [ "$1" = "run" ]; then
  ep=""; prev=""
  for a in "$@"; do [ "$prev" = "--entrypoint" ] && ep="$a"; prev="$a"; done
  bad="${FAKE_SANDBOX_BAD:-}"
  case "$ep" in
    dmesg) [ "$bad" = dmesg ] && { echo "[0.0] Linux version"; exit 0; }; echo "[   0.000000] Starting gVisor..."; exit 0 ;;
    id)    [ "$bad" = id ] && { echo 0; exit 0; }; echo 10001; exit 0 ;;
    touch) [ "$bad" = touch ] && exit 0; exit 1 ;;
    test)  [ "$bad" = test ] && exit 0; exit 1 ;;
    node)  [ "$bad" = node ] && exit 0; exit 1 ;;
  esac
  exit 125
fi
exit 1
EOF
cat > "$BIN/curl" <<'EOF'
#!/usr/bin/env bash
echo "$*" >> "$DOCKER_LOG.curl"
exit "${FAKE_CURL_RC:-0}"
EOF
cat > "$BIN/stat" <<'EOF'
#!/usr/bin/env bash
# stat -c FORMAT FILE
case "$3" in
  *worker-token) [ "$2" = "%a %U %s" ] && echo "${FAKE_TOKEN_STAT:-400 aidevrunner 64}" ;;
  *remote-worker.env) [ "$2" = "%a %G" ] && echo "${FAKE_ENV_STAT:-640 aidevrunner}" ;;
esac
EOF
cat > "$BIN/setfacl" <<'EOF'
#!/usr/bin/env bash
echo "$*" >> "$DOCKER_LOG.setfacl"
exit 0
EOF
chmod +x "$BIN/docker" "$BIN/curl" "$BIN/stat" "$BIN/setfacl"
export PATH="$BIN:$PATH"

reset_install() {
  rm -rf "$RUNNER_HOME" "$RUNNER_ETC"; mkdir -p "$RUNNER_HOME/current/app/dist" "$RUNNER_ETC"
  printf '#!/usr/bin/env bash\necho v24.22.3\n' > "$RUNNER_HOME/current/node"; chmod +x "$RUNNER_HOME/current/node"
  : > "$RUNNER_HOME/current/app/dist/remote-worker-main.js"
  printf '%s' "$MARKER" > "$RUNNER_ETC/worker-token"
  printf 'CONTROL_CENTER_URL=%s\nWORKER_REMOTE_PUBLISH_ENABLED=false\nCODING_TEST_SANDBOX_ENABLED=false\n' "$URL" > "$RUNNER_ETC/remote-worker.env"
  : > "$DOCKER_LOG"; : > "$DOCKER_LOG.curl"
}

pass=0; fail=0
ok()  { echo "PASS  $1"; pass=$((pass + 1)); }
bad() { echo "FAIL  $1"; [ $# -gt 1 ] && echo "$2" | sed 's/^/      /'; fail=$((fail + 1)); }
expect() { # name, expected_exit, expected_substring, args...
  local name="$1" want="$2" needle="$3"; shift 3
  local out code
  out="$(bash "$SCRIPT" "$@" 2>&1)"; code=$?
  LAST_OUT="$out"
  if [ "$code" -eq "$want" ] && grep -qF -- "$needle" <<<"$out"; then ok "$name"; else bad "$name (exit=$code want=$want, missing: $needle)" "$out"; fi
}

# ---------- arguments ----------
reset_install
expect "requires --control-center-url"        2 "--control-center-url is required"
expect "rejects plain http to a remote host"  2 "must be https" --control-center-url "http://control-center.example.invalid"
expect "rejects credentials in the URL"       2 "must be https" --control-center-url "https://user:pw@control-center.example.invalid"
expect "rejects a path or query"              2 "must be https" --control-center-url "$URL/health?x=1"
expect "allows http on loopback"              0 "PREFLIGHT PASS" --control-center-url "http://127.0.0.1:3001"
expect "rejects a tagged test image"          2 "tags refused" --control-center-url "$URL" --test-image "ghcr.io/example-org/aidevteam-runner:latest"
expect "rejects the api image as test image"  2 "tags refused" --control-center-url "$URL" --test-image "ghcr.io/example-org/aidevteam-api@sha256:$(printf 'b%.0s' {1..64})"
expect "rejects unknown argument"             2 "unknown argument" --control-center-url "$URL" --apply
out="$(RUNNER_ETC='relative' bash "$SCRIPT" --control-center-url "$URL" 2>&1)"; code=$?
if [ "$code" -eq 2 ] && grep -qF "RUNNER_ETC must be a safe absolute path" <<<"$out"; then ok "rejects relative RUNNER_ETC"; else bad "rejects relative RUNNER_ETC" "$out"; fi

# ---------- happy path ----------
reset_install
expect "all good without test image passes"   0 "PREFLIGHT PASS" --control-center-url "$URL"
grep -qF "WARN  --test-image not given" <<<"$LAST_OUT" && ok "warns that sandbox checks were skipped" || bad "warns that sandbox checks were skipped" "$LAST_OUT"
grep -qF "Flags: publish=false sandbox=false" <<<"$LAST_OUT" && ok "reports level-0 flags" || bad "reports level-0 flags" "$LAST_OUT"
grep -qF -- "--max-redirs 0" "$DOCKER_LOG.curl" && grep -qF "$URL/health/live" "$DOCKER_LOG.curl" && ok "health probe: GET /health/live, no redirects" || bad "health probe args" "$(cat "$DOCKER_LOG.curl")"
if grep -qF "$MARKER" <<<"$LAST_OUT"; then bad "token content must never be printed"; else ok "token content is never printed"; fi

reset_install
expect "all good with test image passes"      0 "PREFLIGHT PASS" --control-center-url "$URL" --test-image "$IMG"
grep -qF "PASS  test image runs under gVisor" <<<"$LAST_OUT" && ok "confirms gVisor" || bad "confirms gVisor" "$LAST_OUT"
runs="$(grep -c '^run ' "$DOCKER_LOG")"
hardened="$(grep '^run ' "$DOCKER_LOG" | grep -c -- '--rm --runtime runsc --network none --read-only')"
if [ "$runs" -eq 5 ] && [ "$hardened" -eq 5 ]; then ok "every sandbox probe runs with runsc, no network, read-only"; else bad "sandbox probe flags (runs=$runs hardened=$hardened)" "$(cat "$DOCKER_LOG")"; fi
if grep '^run ' "$DOCKER_LOG" | grep -qE -- '-v |--volume|--mount|docker.sock:|--privileged|--env|-e [A-Z]'; then bad "sandbox probes must not mount or pass env" "$(cat "$DOCKER_LOG")"; else ok "sandbox probes mount nothing and pass no env"; fi

# ---------- failures ----------
fail_case() { # name, needle, env assignments...
  local name="$1" needle="$2"; shift 2
  reset_install
  local out code
  out="$(env "$@" bash "$SCRIPT" --control-center-url "$URL" --test-image "$IMG" 2>&1)"; code=$?
  if [ "$code" -eq 1 ] && grep -qF -- "$needle" <<<"$out" && grep -qF "PREFLIGHT FAIL" <<<"$out"; then ok "$name"; else bad "$name (exit=$code)" "$out"; fi
}
fail_case "fails without runsc"                 "FAIL  docker has no runsc runtime" 'FAKE_RUNTIMES={"runc":{}}'
fail_case "fails without userns-remap"          "FAIL  docker userns-remap is not enabled" 'FAKE_SECOPTS=["name=seccomp,profile=builtin"]'
fail_case "fails on token mode 0644"            "FAIL  worker token file mode is 644" "FAKE_TOKEN_STAT=644 aidevrunner 64"
fail_case "fails on token owned by root"        "FAIL  worker token file owner is root" "FAKE_TOKEN_STAT=400 root 64"
fail_case "fails on a too short token file"     "FAIL  worker token file size 5 bytes" "FAKE_TOKEN_STAT=400 aidevrunner 5"
fail_case "fails on world-readable env file"    "FAIL  env file mode is 644" "FAKE_ENV_STAT=644 aidevrunner"
fail_case "fails when Control Center is down"   "FAIL  Control Center not reachable" "FAKE_CURL_RC=7"
fail_case "fails when gVisor is not confirmed"  "FAIL  could not confirm gVisor" "FAKE_SANDBOX_BAD=dmesg"
fail_case "fails when sandbox runs as root"     "FAIL  test image UID is '0'" "FAKE_SANDBOX_BAD=id"
fail_case "fails on writable rootfs"            "FAIL  rootfs is writable" "FAKE_SANDBOX_BAD=touch"
fail_case "fails when docker.sock is visible"   "FAIL  docker.sock visible" "FAKE_SANDBOX_BAD=test"
fail_case "fails when the sandbox has network"  "FAIL  sandbox with --network none reached the network" "FAKE_SANDBOX_BAD=node"

reset_install; rm -f "$RUNNER_ETC/worker-token"
expect "fails when the token file is missing" 1 "FAIL  worker token file missing" --control-center-url "$URL"
reset_install; rm -f "$RUNNER_ETC/worker-token"; ln -s "$RUNNER_ETC/remote-worker.env" "$RUNNER_ETC/worker-token" 2>/dev/null
if [ -L "$RUNNER_ETC/worker-token" ]; then expect "fails when the token file is a symlink" 1 "FAIL  worker token file is a symlink" --control-center-url "$URL"; else ok "symlink case skipped (filesystem has no symlinks)"; fi
reset_install; rm -f "$RUNNER_HOME/current/node"
expect "fails when the release is not installed" 1 "FAIL  installed node missing" --control-center-url "$URL"

reset_install; printf 'WORKER_REMOTE_PUBLISH_ENABLED=yes\n' >> "$RUNNER_ETC/remote-worker.env"
expect "fails on a non-boolean flag"          1 "FAIL  WORKER_REMOTE_PUBLISH_ENABLED must be true or false" --control-center-url "$URL"
reset_install; printf 'CODING_TEST_SANDBOX_ENABLED=true\n' >> "$RUNNER_ETC/remote-worker.env"
expect "sandbox on requires --test-image"     1 "rerun with --test-image" --control-center-url "$URL"
reset_install; printf 'CODING_TEST_SANDBOX_ENABLED=true\nWORKER_REMOTE_PUBLISH_ENABLED=true\n' >> "$RUNNER_ETC/remote-worker.env"
expect "sandbox on with userns requires CODING_TEST_USERNS_UID_BASE" 1 "FAIL  CODING_TEST_USERNS_UID_BASE is missing" --control-center-url "$URL" --test-image "$IMG"
reset_install; printf 'CODING_TEST_SANDBOX_ENABLED=true\nCODING_TEST_USERNS_UID_BASE=999999\n' >> "$RUNNER_ETC/remote-worker.env"
NOACL="$TMP/noacl"; mkdir -p "$NOACL"
cp "$BIN/docker" "$BIN/curl" "$BIN/stat" "$NOACL/"
for tool in bash env grep tail cut tr sed; do
  real="$(command -v "$tool")"
  printf '#!/bin/bash\nexec "%s" "$@"\n' "$real" > "$NOACL/$tool"
  chmod +x "$NOACL/$tool"
done
out="$(PATH="$NOACL" "$BASH" "$SCRIPT" --control-center-url "$URL" --test-image "$IMG" 2>&1)"; code=$?
if [ "$code" -eq 1 ] && grep -qF "FAIL  setfacl not found" <<<"$out"; then ok "sandbox on with userns requires setfacl"; else bad "sandbox on with userns requires setfacl (exit=$code)" "$out"; fi
reset_install; printf 'CODING_TEST_SANDBOX_ENABLED=true\nCODING_TEST_USERNS_UID_BASE=not_a_num\n' >> "$RUNNER_ETC/remote-worker.env"
expect "rejects invalid CODING_TEST_USERNS_UID_BASE without echoing it" 1 "FAIL  CODING_TEST_USERNS_UID_BASE is invalid" --control-center-url "$URL" --test-image "$IMG"
if grep -qF "not_a_num" <<<"$LAST_OUT"; then bad "must not print CODING_TEST_USERNS_UID_BASE value"; else ok "does not echo invalid CODING_TEST_USERNS_UID_BASE"; fi
reset_install; printf 'CODING_TEST_SANDBOX_ENABLED=true\nWORKER_REMOTE_PUBLISH_ENABLED=true\nCODING_TEST_USERNS_UID_BASE=100000\n' >> "$RUNNER_ETC/remote-worker.env"
expect "reports level-3 flags (last value wins)" 0 "Flags: publish=true sandbox=true" --control-center-url "$URL" --test-image "$IMG"
if grep -qF "100000" <<<"$LAST_OUT"; then bad "must not print CODING_TEST_USERNS_UID_BASE value on pass"; else ok "does not echo CODING_TEST_USERNS_UID_BASE on pass"; fi

# ---------- static: the token file is only stat'ed, never read ----------
if grep -nE 'TOKEN_FILE' "$SCRIPT" | grep -vE '^[0-9]+:#' | grep -vE 'TOKEN_FILE="|-L "\$TOKEN_FILE"|-f "\$TOKEN_FILE"|stat -c .* "\$TOKEN_FILE"|\$TOKEN_FILE \(|\$TOKEN_FILE"$|: \$TOKEN_FILE' >/dev/null; then
  bad "TOKEN_FILE used outside stat/-f/-L" "$(grep -nE 'TOKEN_FILE' "$SCRIPT")"
else
  ok "TOKEN_FILE is only stat'ed and tested, never read"
fi
if grep -nE '(cat|source|grep|head|tail|cut|sha256sum|base64|xxd|od)[[:space:]][^|]*TOKEN_FILE|<[[:space:]]*"?\$TOKEN_FILE' "$SCRIPT" >/dev/null; then bad "a read command touches TOKEN_FILE"; else ok "no read command touches TOKEN_FILE"; fi

echo
echo "test_runner_preflight: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
