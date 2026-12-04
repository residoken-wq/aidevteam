#!/usr/bin/env bash
# smoke.sh — manual post-deploy smoke checks run BY A HUMAN OPERATOR.
#
# Rules enforced here (D-2026-12-04-01):
#   - GET requests only; no login, no cookies, no tokens, no secrets.
#   - Never logs response bodies (status codes and header names only).
#   - Strict URL validation (http(s)://host[:port], no path, no extra characters).
#   - Strict curl transport flags: --max-time 10, --proto =http,https, --max-redirs 3; never skips TLS verification.
#
# Usage:
#   deploy/smoke.sh --api-url http://127.0.0.1:3001 --web-url http://192.168.250.40:3301 [--public-url https://aicenter.conix.cloud]

set -uo pipefail

API_URL=""
WEB_URL=""
PUBLIC_URL=""

URL_RE='^https?://([A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?)(:([0-9]{1,5}))?$'
HTTPS_URL_RE='^https://([A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?)(:([0-9]{1,5}))?$'

die() { echo "ERROR: $*" >&2; exit 2; }
usage() { sed -n '2,12p' "$0"; }

validate_url() {
  local flag="$1" val="$2" re="$3"
  [[ "$val" != *$'\n'* && "$val" != *$'\r'* ]] || die "invalid $flag"
  [[ "$val" =~ $re ]] || die "invalid $flag (expected scheme://host[:port]): $val"
  local host="${BASH_REMATCH[1]}"
  local port="${BASH_REMATCH[4]:-}"
  [[ "$host" != *..* ]] || die "invalid host in $flag: $val"
  if [ -n "$port" ]; then
    [ "$port" -ge 1 ] && [ "$port" -le 65535 ] || die "invalid port in $flag: $val"
  fi
}

while [ $# -gt 0 ]; do
  case "$1" in
    --api-url)    [ $# -ge 2 ] || die "--api-url needs a value"; API_URL="$2"; shift 2 ;;
    --web-url)    [ $# -ge 2 ] || die "--web-url needs a value"; WEB_URL="$2"; shift 2 ;;
    --public-url) [ $# -ge 2 ] || die "--public-url needs a value"; PUBLIC_URL="$2"; shift 2 ;;
    -h|--help)    usage; exit 0 ;;
    *)            die "unknown argument: $1" ;;
  esac
done

[ -n "$API_URL" ] || die "--api-url is required"
[ -n "$WEB_URL" ] || die "--web-url is required"
validate_url "--api-url" "$API_URL" "$URL_RE"
validate_url "--web-url" "$WEB_URL" "$URL_RE"
if [ -n "$PUBLIC_URL" ]; then
  validate_url "--public-url" "$PUBLIC_URL" "$HTTPS_URL_RE"
fi

command -v curl >/dev/null || die "curl not found"

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT

fail_count=0
record_pass() { echo "PASS $1"; }
record_fail() { echo "FAIL $1 $2"; fail_count=$((fail_count + 1)); }

# Perform GET and populate hdr_file / body_file; echoes HTTP status code or sets curl_err.
do_get() {
  local url="$1" hdr="$2" body="$3"
  : > "$hdr"
  : > "$body"
  curl -sS --max-time 10 --proto =http,https --max-redirs 3 -D "$hdr" -o "$body" -w '%{http_code}' "$url" 2>/dev/null
}

extract_authority() {
  local u="$1"
  u="${u#https://}"
  u="${u#http://}"
  printf '%s' "$u" | tr '[:upper:]' '[:lower:]'
}

extract_location() {
  local hdr="$1"
  tr -d '\r' < "$hdr" \
    | awk 'BEGIN{IGNORECASE=1} /^location:[[:space:]]*/ {sub(/^[^:]*:[[:space:]]*/, ""); loc=$0} END{print loc}'
}

is_same_origin_redirect() {
  local base_url="$1" location="$2" require_https="$3"
  [ -n "$location" ] || return 1
  if [[ "$location" == /* && "$location" != //* ]]; then
    return 0
  fi
  local base_auth loc_scheme loc_auth
  base_auth="$(extract_authority "$base_url")"
  if [[ "$location" =~ ^(https?)://([^/?#]+)([/?#].*)?$ ]]; then
    loc_scheme="$(printf '%s' "${BASH_REMATCH[1]}" | tr '[:upper:]' '[:lower:]')"
    loc_auth="$(printf '%s' "${BASH_REMATCH[2]}" | tr '[:upper:]' '[:lower:]')"
    if [ "$require_https" = "1" ] && [ "$loc_scheme" != "https" ]; then
      return 1
    fi
    [ "$loc_auth" = "$base_auth" ] && return 0
  fi
  return 1
}

# 1. API liveness
hdr="$TMP/api-live.hdr"; body="$TMP/api-live.body"
status="$(do_get "${API_URL}/health/live" "$hdr" "$body")"; rc=$?
if [ "$rc" -ne 0 ]; then
  record_fail "api-live" "curl_exit=$rc"
elif [ "$status" != "200" ]; then
  record_fail "api-live" "status=$status"
else
  record_pass "api-live"
fi

# 2. API readiness (200 + DB ok in JSON body; body is never logged)
hdr="$TMP/api-ready.hdr"; body="$TMP/api-ready.body"
status="$(do_get "${API_URL}/health/ready" "$hdr" "$body")"; rc=$?
if [ "$rc" -ne 0 ]; then
  record_fail "api-ready" "curl_exit=$rc"
elif [ "$status" != "200" ]; then
  record_fail "api-ready" "status=$status"
else
  compact="$(tr -d '[:space:]' < "$body")"
  if [[ "$compact" == *'"status":"ok"'* && "$compact" == *'"database":"ok"'* ]]; then
    record_pass "api-ready"
  else
    record_fail "api-ready" "db_not_ok"
  fi
fi

# 3. Web root / login redirect (never follow external redirects)
hdr="$TMP/web-root.hdr"; body="$TMP/web-root.body"
status="$(do_get "${WEB_URL}/" "$hdr" "$body")"; rc=$?
if [ "$rc" -ne 0 ]; then
  record_fail "web-root" "curl_exit=$rc"
elif [ "$status" = "200" ]; then
  record_pass "web-root"
elif [[ "$status" =~ ^30[12378]$ ]]; then
  loc="$(extract_location "$hdr")"
  if is_same_origin_redirect "$WEB_URL" "$loc" "0"; then
    record_pass "web-root"
  else
    record_fail "web-root" "external_or_invalid_redirect"
  fi
else
  record_fail "web-root" "status=$status"
fi

# 4 & 5. Public HTTPS URL + security headers (optional)
if [ -n "$PUBLIC_URL" ]; then
  hdr="$TMP/public-root.hdr"; body="$TMP/public-root.body"
  status="$(do_get "${PUBLIC_URL}/" "$hdr" "$body")"; rc=$?
  if [ "$rc" -ne 0 ]; then
    record_fail "public-root" "curl_exit=$rc"
    record_fail "public-headers" "curl_exit=$rc"
  else
    if [ "$status" = "200" ]; then
      record_pass "public-root"
    elif [[ "$status" =~ ^30[12378]$ ]]; then
      loc="$(extract_location "$hdr")"
      if is_same_origin_redirect "$PUBLIC_URL" "$loc" "1"; then
        record_pass "public-root"
      else
        record_fail "public-root" "external_or_downgrade_redirect"
      fi
    else
      record_fail "public-root" "status=$status"
    fi

    # Check presence of baseline security headers (names only logged).
    missing=""
    clean_hdr="$(tr -d '\r' < "$hdr")"
    for h in strict-transport-security x-content-type-options content-security-policy; do
      if ! printf '%s\n' "$clean_hdr" | grep -Eqi "^${h}:[[:space:]]*[^[:space:]]"; then
        missing="${missing:+${missing},}${h}"
      fi
    done
    if [ -n "$missing" ]; then
      record_fail "public-headers" "missing=$missing"
    else
      record_pass "public-headers"
    fi
  fi
fi

[ "$fail_count" -eq 0 ]
