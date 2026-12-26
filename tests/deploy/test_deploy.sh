#!/usr/bin/env bash
# Tests for deploy/deploy.sh argument validation and dry-run plan. No docker daemon needed.
# Test data is fake: owner "example-org", digests are synthetic.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SCRIPT="$ROOT/deploy/deploy.sh"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
export DEPLOY_DIR="$TMP" COMPOSE_PROJECT=aidevteam-test COMPOSE_FILE="$ROOT/deploy/compose.yaml"

D1="sha256:$(printf 'a%.0s' {1..64})"
D2="sha256:$(printf 'b%.0s' {1..64})"
API="ghcr.io/example-org/aidevteam-api@$D1"
WEB="ghcr.io/example-org/aidevteam-web@$D2"
APPROVAL="https://github.com/example-org/aidevteam/pull/12#issuecomment-1001"
HEALTH="http://127.0.0.1:3001/health/ready"

pass=0; fail=0
expect() { # name, expected_exit, expected_substring, args...
  local name="$1" want="$2" needle="$3"; shift 3
  local out code
  out="$(bash "$SCRIPT" "$@" 2>&1)"; code=$?
  if [ "$code" -eq "$want" ] && grep -qF -- "$needle" <<<"$out"; then
    echo "PASS  $name"; pass=$((pass + 1))
  else
    echo "FAIL  $name (exit=$code want=$want, missing: $needle)"; echo "$out" | sed 's/^/      /'; fail=$((fail + 1))
  fi
}

expect "valid dry-run deploy"            0 "DRY-RUN: docker compose" --image "api=$API" --image "web=$WEB" --approval-ref "$APPROVAL" --health-url "$HEALTH" --dry-run
expect "dry-run writes digest env"       0 "IMAGE_API=$API"          --image "api=$API" --image "web=$WEB" --approval-ref "$APPROVAL" --health-url "$HEALTH" --dry-run
expect "rejects tag instead of digest"   2 "tags refused"            --image "api=ghcr.io/example-org/aidevteam-api:latest" --approval-ref "$APPROVAL" --health-url "$HEALTH" --dry-run
expect "rejects short digest"            2 "tags refused"            --image "api=ghcr.io/example-org/aidevteam-api@sha256:abc" --approval-ref "$APPROVAL" --health-url "$HEALTH" --dry-run
expect "rejects other registry"          2 "tags refused"            --image "api=docker.io/example-org/aidevteam-api@$D1" --approval-ref "$APPROVAL" --health-url "$HEALTH" --dry-run
expect "rejects service/image mismatch"  2 "does not match service"  --image "web=$API" --approval-ref "$APPROVAL" --health-url "$HEALTH" --dry-run
expect "rejects duplicate service"       2 "duplicate service"       --image "api=$API" --image "api=$API" --approval-ref "$APPROVAL" --health-url "$HEALTH" --dry-run
expect "requires approval ref"           2 "--approval-ref must be"  --image "api=$API" --health-url "$HEALTH" --dry-run
expect "rejects non-comment approval"    2 "--approval-ref must be"  --image "api=$API" --approval-ref "https://github.com/example-org/aidevteam/pull/12" --health-url "$HEALTH" --dry-run
expect "rejects injection in service"    2 "invalid service name"    --image 'a;rm -rf /='"$API" --approval-ref "$APPROVAL" --health-url "$HEALTH" --dry-run
expect "requires health url"             2 "--health-url is required" --image "api=$API" --approval-ref "$APPROVAL" --dry-run
expect "rejects bad health url"          2 "invalid --health-url"    --image "api=$API" --approval-ref "$APPROVAL" --health-url 'http://x/$(id)' --dry-run
expect "rejects unknown arg"             2 "unknown argument"        --force
expect "rollback needs previous release" 2 "no previous release"     --rollback --health-url "$HEALTH" --dry-run

# rollback dry-run with a recorded previous release
printf 'IMAGE_API=%s\n' "$API" > "$TMP/release.prev.env"
expect "rollback dry-run plan"           0 "DRY-RUN: docker compose" --rollback --health-url "$HEALTH" --dry-run
expect "rollback uses --remove-orphans"  0 "up -d --remove-orphans"  --rollback --health-url "$HEALTH" --dry-run

# host.env is passed to compose before release env when present
printf 'WEB_PUBLISH_ADDR=192.168.250.40\nWEB_PUBLISH_PORT=3301\n' > "$TMP/host.env"
expect "dry-run includes host.env"       0 "--env-file $TMP/host.env --env-file" --image "api=$API" --image "web=$WEB" --approval-ref "$APPROVAL" --health-url "http://192.168.250.40:3301/" --dry-run
rm -f "$TMP/host.env"

# host.env with SMTP_PASSWORD_HOST_FILE also passes deploy.sh --dry-run
printf 'WEB_PUBLISH_ADDR=192.168.250.40\nWEB_PUBLISH_PORT=3301\nSMTP_PASSWORD_HOST_FILE=/etc/aidevteam/smtp-password\n' > "$TMP/host.env"
expect "dry-run includes host.env with smtp file" 0 "--env-file $TMP/host.env --env-file" --image "api=$API" --image "web=$WEB" --approval-ref "$APPROVAL" --health-url "http://192.168.250.40:3301/" --dry-run
rm -f "$TMP/host.env"

# ---------- notifier service in deploy/compose.yaml & host.env.example (OPS-06) ----------
COMPOSE_YAML="$ROOT/deploy/compose.yaml"
HOST_ENV_EXAMPLE="$ROOT/deploy/host.env.example"

# Structured extraction of x-hardening block and services.notifier block
HARDENING_BLOCK="$(awk '
  /^x-hardening:/ { in_block=1; print; next }
  in_block && /^[^[:space:]#]/ { exit }
  in_block { print }
' "$COMPOSE_YAML")"

NOTIFIER_BLOCK="$(awk '
  /^services:/ { in_services=1; next }
  in_services && /^[^[:space:]#]/ { exit }
  in_services && /^  notifier:[[:space:]]*$/ { in_notifier=1; print; next }
  in_notifier && /^  [a-zA-Z0-9_-]+:/ { exit }
  in_notifier { print }
' "$COMPOSE_YAML")"

check_compose() { # name, haystack, mode (has|lacks), regex
  local name="$1" text="$2" mode="$3" pattern="$4"
  if [ "$mode" = "has" ]; then
    if grep -Eq -- "$pattern" <<<"$text"; then
      echo "PASS  $name"; pass=$((pass + 1))
    else
      echo "FAIL  $name (missing pattern: $pattern)"; fail=$((fail + 1))
    fi
  else
    if ! grep -Eq -- "$pattern" <<<"$text"; then
      echo "PASS  $name"; pass=$((pass + 1))
    else
      echo "FAIL  $name (forbidden pattern matched: $pattern)"; fail=$((fail + 1))
    fi
  fi
}

check_compose "compose hardening has read_only: true"        "$HARDENING_BLOCK" has   '^[[:space:]]*read_only:[[:space:]]*true'
check_compose "compose hardening has no-new-privileges"      "$HARDENING_BLOCK" has   'no-new-privileges:true'
check_compose "compose hardening has cap_drop ALL"           "$HARDENING_BLOCK" has   '^[[:space:]]*-[[:space:]]*ALL[[:space:]]*$'
check_compose "compose defines notifier service"             "$NOTIFIER_BLOCK"  has   '^  notifier:'
check_compose "notifier reuses hardening anchor"             "$NOTIFIER_BLOCK"  has   '<<:[[:space:]]*\*hardening'
check_compose "notifier uses IMAGE_API"                      "$NOTIFIER_BLOCK"  has   'IMAGE_API'
check_compose "notifier runs dist/notifier-main.js"          "$NOTIFIER_BLOCK"  has   'dist/notifier-main\.js'
check_compose "notifier joins internal network"              "$NOTIFIER_BLOCK"  has   'networks:.*internal'
check_compose "notifier depends on api"                      "$NOTIFIER_BLOCK"  has   'depends_on:'
check_compose "notifier mounts smtp password ro with /dev/null fallback" "$NOTIFIER_BLOCK" has '\$\{SMTP_PASSWORD_HOST_FILE:-/dev/null\}:/run/secrets/smtp_password:ro'
check_compose "notifier exposes no ports"                    "$NOTIFIER_BLOCK"  lacks '^[[:space:]]*ports:'
check_compose "host.env.example defines empty SMTP_PASSWORD_HOST_FILE" "$(cat "$HOST_ENV_EXAMPLE")" has '^SMTP_PASSWORD_HOST_FILE=[[:space:]]*$'

# ---------- worker service + GitHub App key mount (OPS-09) ----------
service_block() { # service name -> its block under services:
  awk -v svc="$1" '
    /^services:/ { in_services=1; next }
    in_services && /^[^[:space:]#]/ { exit }
    in_services && $0 ~ "^  " svc ":[[:space:]]*$" { in_svc=1; print; next }
    in_svc && /^  [a-zA-Z0-9_-]+:/ { exit }
    in_svc { print }
  ' "$COMPOSE_YAML"
}
WORKER_BLOCK="$(service_block worker)"
API_BLOCK="$(service_block api)"
KEY_MOUNT='\$\{GITHUB_APP_PRIVATE_KEY_HOST_FILE:-/dev/null\}:/run/secrets/github_app_private_key:ro'
check_compose "compose defines worker service"               "$WORKER_BLOCK" has   '^  worker:'
check_compose "worker reuses hardening anchor"               "$WORKER_BLOCK" has   '<<:[[:space:]]*\*hardening'
check_compose "worker uses IMAGE_API"                        "$WORKER_BLOCK" has   'IMAGE_API'
check_compose "worker runs dist/worker-main.js"              "$WORKER_BLOCK" has   'dist/worker-main\.js'
check_compose "worker joins internal network"                "$WORKER_BLOCK" has   'networks:.*internal'
check_compose "worker exposes no ports"                      "$WORKER_BLOCK" lacks '^[[:space:]]*ports:'
check_compose "worker mounts GitHub App key ro"              "$WORKER_BLOCK" has   "$KEY_MOUNT"
check_compose "worker mounts smtp password ro"               "$WORKER_BLOCK" has   '\$\{SMTP_PASSWORD_HOST_FILE:-/dev/null\}:/run/secrets/smtp_password:ro'
check_compose "api mounts GitHub App key ro"                 "$API_BLOCK"    has   "$KEY_MOUNT"
check_compose "host.env.example defines empty GITHUB_APP_PRIVATE_KEY_HOST_FILE" "$(cat "$HOST_ENV_EXAMPLE")" has '^GITHUB_APP_PRIVATE_KEY_HOST_FILE=[[:space:]]*$'

# ---------- KEK directory mount for db: provider secrets (OPS-18, SEC-1 / ADR-015) ----------
KEK_MOUNT='\$\{PROVIDER_SECRET_KEK_HOST_DIR:-/dev/null\}:/run/secrets/kek:ro'
check_compose "api mounts KEK dir ro with /dev/null fallback"    "$API_BLOCK"    has   "$KEK_MOUNT"
check_compose "worker mounts KEK dir ro with /dev/null fallback" "$WORKER_BLOCK" has   "$KEK_MOUNT"
check_compose "notifier does not mount KEK dir"                  "$(service_block notifier)" lacks 'PROVIDER_SECRET_KEK_HOST_DIR'
check_compose "web does not mount KEK dir"                       "$(service_block web)"      lacks 'PROVIDER_SECRET_KEK_HOST_DIR'
check_compose "host.env.example defines empty PROVIDER_SECRET_KEK_HOST_DIR" "$(cat "$HOST_ENV_EXAMPLE")" has '^PROVIDER_SECRET_KEK_HOST_DIR=[[:space:]]*$'

# ---------- separate stacks on one VPS (OPS-01: staging next to production) ----------
ARGS=(--image "api=$API" --image "web=$WEB" --approval-ref "$APPROVAL" --health-url "$HEALTH" --dry-run)
COMPOSE_PROJECT= DEPLOY_DIR=/opt/aidevteam expect "default project name"          0 "--project-name aidevteam " "${ARGS[@]}"
COMPOSE_PROJECT=aidevteam-staging DEPLOY_DIR="$TMP/staging" expect "staging project name"          0 "--project-name aidevteam-staging " "${ARGS[@]}"
COMPOSE_PROJECT= DEPLOY_DIR="$TMP/staging" expect "non-default dir needs project" 2 "COMPOSE_PROJECT must be set" "${ARGS[@]}"
COMPOSE_PROJECT=aidevteam-staging DEPLOY_DIR=/opt/aidevteam expect "non-default project needs dir" 2 "DEPLOY_DIR must be set" "${ARGS[@]}"
COMPOSE_PROJECT=aidevteam DEPLOY_DIR="$TMP/staging" expect "non-default dir refuses prod project" 2 "must differ from the production project" "${ARGS[@]}"
COMPOSE_PROJECT='x;id' DEPLOY_DIR="$TMP/staging" expect "rejects bad project name"      2 "invalid COMPOSE_PROJECT" "${ARGS[@]}"
mkdir -p "$TMP/staging" && printf 'aidevteam-staging
' > "$TMP/staging/.compose-project"
COMPOSE_PROJECT=aidevteam-other DEPLOY_DIR="$TMP/staging" expect "rejects project mismatch"      2 "belongs to compose project" "${ARGS[@]}"
COMPOSE_PROJECT=aidevteam-staging DEPLOY_DIR="$TMP/staging" expect "accepts recorded project"      0 "--project-name aidevteam-staging " "${ARGS[@]}"
rm -rf "$TMP/staging"

# dry-run must not create state files
if [ ! -e "$TMP/release.env" ] && [ ! -e "$TMP/deploy.log" ] && [ ! -e "$TMP/release.next.env" ]; then
  echo "PASS  dry-run leaves no state files"; pass=$((pass + 1))
else
  echo "FAIL  dry-run created state files"; ls -la "$TMP"; fail=$((fail + 1))
fi

echo "---"; echo "passed=$pass failed=$fail"
[ "$fail" -eq 0 ]
