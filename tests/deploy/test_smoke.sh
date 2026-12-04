#!/usr/bin/env bash
# Tests for deploy/smoke.sh using a fake `curl` on PATH. No network needed.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SCRIPT="$ROOT/deploy/smoke.sh"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT

mkdir -p "$TMP/bin"
cat > "$TMP/bin/curl" <<'EOF'
#!/usr/bin/env bash
set -uo pipefail

hdr=""
out=""
write_fmt=""
has_max_time=0
has_proto=0
has_max_redirs=0
url=""

while [ $# -gt 0 ]; do
  case "$1" in
    -k|--insecure|-b|--cookie|-d|--data|--data-raw|-X)
      echo "FORBIDDEN CURL FLAG: $1" >&2
      exit 99
      ;;
    --max-time)
      has_max_time=1
      shift 2
      ;;
    --proto)
      [ "${2:-}" = "=http,https" ] && has_proto=1
      shift 2
      ;;
    --max-redirs)
      [ "${2:-}" = "3" ] && has_max_redirs=1
      shift 2
      ;;
    -D) hdr="$2"; shift 2 ;;
    -o) out="$2"; shift 2 ;;
    -w) write_fmt="$2"; shift 2 ;;
    -s|-S|-sS) shift ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done

if [ "$has_max_time" -ne 1 ] || [ "$has_proto" -ne 1 ] || [ "$has_max_redirs" -ne 1 ]; then
  echo "MISSING REQUIRED CURL FLAGS" >&2
  exit 98
fi

scenario="${FAKE_CURL_SCENARIO:-all_pass}"

if [ "$scenario" = "timeout" ] && [[ "$url" == *"/health/ready" ]]; then
  echo "curl: (28) Operation timed out" >&2
  exit 28
fi

emit() {
  local code="$1" headers="$2" body="$3"
  [ -n "$hdr" ] && printf '%s\r\n' "$headers" > "$hdr"
  [ -n "$out" ] && printf '%s' "$body" > "$out"
  [ "$write_fmt" = "%{http_code}" ] && printf '%s' "$code"
}

case "$url" in
  *"/health/live")
    emit "200" $'HTTP/1.1 200 OK\r\nCache-Control: no-store' '{"status":"ok","checks":{},"marker":"FAKE_BODY_SHOULD_NOT_APPEAR"}'
    ;;
  *"/health/ready")
    if [ "$scenario" = "ready_503" ]; then
      emit "503" $'HTTP/1.1 503 Service Unavailable\r\nCache-Control: no-store' '{"status":"unavailable","checks":{"database":"unavailable","migrations":"unavailable"},"marker":"FAKE_BODY_SHOULD_NOT_APPEAR"}'
    elif [ "$scenario" = "ready_503_ok_body" ]; then
      emit "503" $'HTTP/1.1 503 Service Unavailable' '{"status":"ok","checks":{"database":"ok","migrations":"ok"}}'
    elif [ "$scenario" = "ready_db_bad" ]; then
      emit "200" $'HTTP/1.1 200 OK' '{"status":"unavailable","checks":{"database":"unavailable","migrations":"ok"}}'
    else
      emit "200" $'HTTP/1.1 200 OK\r\nCache-Control: no-store' '{"status":"ok","checks":{"database":"ok","migrations":"ok"},"marker":"FAKE_BODY_SHOULD_NOT_APPEAR"}'
    fi
    ;;
  "http://192.168.250.40:3301/")
    if [ "$scenario" = "web_ext_redirect" ]; then
      emit "302" $'HTTP/1.1 302 Found\r\nLocation: https://evil.example/login' 'FAKE_BODY_SHOULD_NOT_APPEAR'
    elif [ "$scenario" = "web_redirect_login" ]; then
      emit "307" $'HTTP/1.1 307 Temporary Redirect\r\nLocation: /login' 'FAKE_BODY_SHOULD_NOT_APPEAR'
    else
      emit "200" $'HTTP/1.1 200 OK' '<html>FAKE_BODY_SHOULD_NOT_APPEAR</html>'
    fi
    ;;
  "https://aicenter.conix.cloud/")
    if [ "$scenario" = "no_hsts" ]; then
      emit "307" $'HTTP/2 307\r\nlocation: /login\r\nx-content-type-options: nosniff\r\ncontent-security-policy: frame-ancestors '\''none'\''' 'FAKE_BODY_SHOULD_NOT_APPEAR'
    elif [ "$scenario" = "no_csp" ]; then
      emit "200" $'HTTP/2 200\r\nstrict-transport-security: max-age=31536000\r\nx-content-type-options: nosniff' 'FAKE_BODY_SHOULD_NOT_APPEAR'
    elif [ "$scenario" = "public_ext_redirect" ]; then
      emit "302" $'HTTP/2 302\r\nlocation: https://other.example/\r\nstrict-transport-security: max-age=31536000\r\nx-content-type-options: nosniff\r\ncontent-security-policy: frame-ancestors '\''none'\''' 'FAKE_BODY_SHOULD_NOT_APPEAR'
    else
      emit "307" $'HTTP/2 307\r\nlocation: /login\r\nstrict-transport-security: max-age=31536000\r\nx-content-type-options: nosniff\r\ncontent-security-policy: frame-ancestors '\''none'\''; base-uri '\''self'\''; form-action '\''self'\''; object-src '\''none'\''' 'FAKE_BODY_SHOULD_NOT_APPEAR'
    fi
    ;;
  *)
    emit "404" $'HTTP/1.1 404 Not Found' 'not found'
    ;;
esac
EOF
chmod +x "$TMP/bin/curl"

pass=0; fail=0

run_smoke() {
  local scenario="$1"; shift
  env PATH="$TMP/bin:$PATH" FAKE_CURL_SCENARIO="$scenario" bash "$SCRIPT" "$@" 2>&1
}

expect_case() { # name, scenario, want_exit, want_pattern, forbidden_pattern, args...
  local name="$1" scenario="$2" want="$3" want_re="$4" forbid_re="$5"; shift 5
  local out code
  out="$(run_smoke "$scenario" "$@")"; code=$?
  if [ "$code" -eq "$want" ] && grep -Eq -- "$want_re" <<<"$out" && { [ -z "$forbid_re" ] || ! grep -Fq -- "$forbid_re" <<<"$out"; }; then
    echo "PASS  $name"; pass=$((pass + 1))
  else
    echo "FAIL  $name (exit=$code want=$want)"; echo "$out" | sed 's/^/      /'; fail=$((fail + 1))
  fi
}

API="http://127.0.0.1:3001"
WEB="http://192.168.250.40:3301"
PUB="https://aicenter.conix.cloud"

# Static safety checks on deploy/smoke.sh
if grep -Eq '(^|[[:space:]])(-k|--insecure)([[:space:]]|$)' "$SCRIPT"; then
  echo "FAIL  smoke.sh must not contain -k or --insecure"; fail=$((fail + 1))
else
  echo "PASS  smoke.sh has no -k or --insecure"; pass=$((pass + 1))
fi

# Positive scenarios (including no-body-leak check)
expect_case "all pass with public-url"       "all_pass"            0 "^PASS public-headers$"           "FAKE_BODY_SHOULD_NOT_APPEAR" --api-url "$API" --web-url "$WEB" --public-url "$PUB"
expect_case "all pass without public-url"    "web_redirect_login"  0 "^PASS web-root$"                 "FAKE_BODY_SHOULD_NOT_APPEAR" --api-url "$API" --web-url "$WEB"

# Failure scenarios (exit 1)
expect_case "ready 503 -> exit 1 + FAIL"     "ready_503"           1 "^FAIL api-ready status=503$"     "FAKE_BODY_SHOULD_NOT_APPEAR" --api-url "$API" --web-url "$WEB" --public-url "$PUB"
expect_case "ready 503 even ok body -> FAIL" "ready_503_ok_body"   1 "^FAIL api-ready status=503$"     ""                            --api-url "$API" --web-url "$WEB"
expect_case "ready db unavailable -> FAIL"   "ready_db_bad"        1 "^FAIL api-ready db_not_ok$"      ""                            --api-url "$API" --web-url "$WEB"
expect_case "missing HSTS -> FAIL"           "no_hsts"             1 "^FAIL public-headers missing=strict-transport-security$" "FAKE_BODY_SHOULD_NOT_APPEAR" --api-url "$API" --web-url "$WEB" --public-url "$PUB"
expect_case "missing CSP -> FAIL"            "no_csp"              1 "^FAIL public-headers missing=content-security-policy$" "" --api-url "$API" --web-url "$WEB" --public-url "$PUB"
expect_case "simulated timeout -> FAIL"      "timeout"             1 "^FAIL api-ready curl_exit=28$"   ""                            --api-url "$API" --web-url "$WEB"
expect_case "web external redirect -> FAIL"  "web_ext_redirect"    1 "^FAIL web-root external_or_invalid_redirect$" ""             --api-url "$API" --web-url "$WEB"
expect_case "public external redirect -> FAIL" "public_ext_redirect" 1 "^FAIL public-root external_or_downgrade_redirect$" ""       --api-url "$API" --web-url "$WEB" --public-url "$PUB"

# URL / argument validation (exit 2)
expect_case "rejects URL with path"          "all_pass" 2 "invalid --api-url" "" --api-url "http://127.0.0.1:3001/health" --web-url "$WEB"
expect_case "rejects URL with semicolon"     "all_pass" 2 "invalid --web-url" "" --api-url "$API" --web-url "http://192.168.250.40:3301;id"
expect_case "rejects URL with space"         "all_pass" 2 "invalid --web-url" "" --api-url "$API" --web-url "http://192.168.250.40:3301 /"
expect_case "rejects file:// URL"            "all_pass" 2 "invalid --api-url" "" --api-url "file:///etc/passwd" --web-url "$WEB"
expect_case "rejects http public-url"        "all_pass" 2 "invalid --public-url" "" --api-url "$API" --web-url "$WEB" --public-url "http://aicenter.conix.cloud"
expect_case "requires --api-url"             "all_pass" 2 "--api-url is required" "" --web-url "$WEB"
expect_case "requires --web-url"             "all_pass" 2 "--web-url is required" "" --api-url "$API"
expect_case "rejects unknown arg"            "all_pass" 2 "unknown argument" "" --api-url "$API" --web-url "$WEB" --insecure

echo "---"
echo "passed=$pass failed=$fail"
[ "$fail" -eq 0 ]
