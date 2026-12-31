#!/usr/bin/env bash
# Local browser E2E (P2-10 AC-8): builds, starts api + web against a *_test PostgreSQL database with fake data,
# runs tests/e2e/*.e2e.cjs, then stops everything. Needs PGHOST/PGPORT/PGUSER (trust auth) and `playwright`.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DB=e2e_ui_test
API_PORT=3911; WEB_PORT=3910
export BASE_URL="http://localhost:$WEB_PORT"
# P9-07C: a doc capture must name its release. Checked here so a missing value fails before the DB and the builds.
if [ -n "${DOC_CAPTURE_OUT:-}" ]; then
  [[ "${DOC_CAPTURE_RELEASE_VERSION:-}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "DOC_CAPTURE_OUT needs DOC_CAPTURE_RELEASE_VERSION=X.Y.Z" >&2; exit 2; }
  [[ "${DOC_CAPTURE_RELEASE_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || { echo "DOC_CAPTURE_OUT needs DOC_CAPTURE_RELEASE_SHA=<40 lowercase hex>" >&2; exit 2; }
fi
pids=()
free_ports() { # next-server renames its process, so stop whatever listens on our ports
  for port in $API_PORT $WEB_PORT; do pid="$(lsof -ti tcp:$port 2>/dev/null || true)"; [ -n "$pid" ] && kill $pid 2>/dev/null || true; done
}
cleanup() { for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done; free_ports; }
trap cleanup EXIT
free_ports; sleep 1
for port in $API_PORT $WEB_PORT; do ! lsof -ti tcp:$port >/dev/null 2>&1 || { echo "port $port still in use"; exit 2; }; done

psql -w -X -q -d postgres -c "SET client_min_messages = warning" -c "DROP DATABASE IF EXISTS $DB" -c "CREATE DATABASE $DB"
export DATABASE_URL="postgres://${PGUSER:-postgres}@${PGHOST}:${PGPORT:-5432}/$DB"
(cd "$ROOT" && pnpm build:packages >/dev/null && pnpm --filter @aidevteam/api build >/dev/null && API_INTERNAL_URL="http://127.0.0.1:$API_PORT" pnpm --filter @aidevteam/web build >/dev/null)
# Same as the web Dockerfile: the standalone server does not include static assets by itself.
rm -rf "$ROOT/apps/web/.next/standalone/apps/web/.next/static" "$ROOT/apps/web/.next/standalone/apps/web/public"
cp -r "$ROOT/apps/web/.next/static" "$ROOT/apps/web/.next/standalone/apps/web/.next/static"
cp -r "$ROOT/apps/web/public" "$ROOT/apps/web/.next/standalone/apps/web/public"
node "$ROOT/packages/db/dist/cli.js" up >/dev/null 2>&1
node "$ROOT/packages/db/dist/seed-cli.js" >/dev/null 2>&1
node "$ROOT/packages/db/dist/allowlist-cli.js" add 900000003 e2e >/dev/null 2>&1
node "$ROOT/packages/db/dist/admin-cli.js" role grant 900000001 org-test-a org_admin >/dev/null 2>&1
node "$ROOT/packages/db/dist/admin-cli.js" role grant 900000003 org-test-a maintainer >/dev/null 2>&1
node "$ROOT/packages/db/dist/admin-cli.js" role grant 900000002 org-test-a viewer >/dev/null 2>&1
node "$ROOT/packages/db/dist/allowlist-cli.js" add 900000005 e2e-platform >/dev/null 2>&1
node "$ROOT/packages/db/dist/admin-cli.js" platform grant 900000005 e2e >/dev/null 2>&1
# P2-13: project-scoped user (role project_member, assignments made by project-access.e2e.cjs)
node "$ROOT/packages/db/dist/allowlist-cli.js" add 900000006 e2e-project-member >/dev/null 2>&1
node "$ROOT/packages/db/dist/admin-cli.js" role grant 900000006 org-test-a project_member >/dev/null 2>&1

session() { # create a fake session row for a seeded fake user, print the raw token
  local t h n
  t="$(node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))")"
  # Pass the token through the environment, not argv: a base64url token can start with "-", which node would
  # parse as an option ("bad option"), leaving an empty hash and a session that never works (~1 in 64 per token).
  h="$(T="$t" node -e "console.log(require('crypto').createHash('sha256').update(process.env.T).digest('hex'))")"
  [[ "$h" =~ ^[0-9a-f]{64}$ ]] || { echo "session: could not hash token for $1" >&2; return 1; }
  n="$(psql -w -X -q -t -A -d "$DB" -c "WITH s AS (INSERT INTO sessions (user_id, token_hash, expires_at) SELECT id, decode('$h','hex'), now() + interval '1 hour' FROM users WHERE github_user_id = $1 RETURNING 1) SELECT count(*) FROM s")"
  [ "$n" = "1" ] || { echo "session: no session created for $1" >&2; return 1; }
  echo "$t"
}
# Assign separately: `export X="$(…)"` would hide a failing session() from set -e.
ADMIN_TOKEN="$(session 900000001)"; MAINT_TOKEN="$(session 900000003)"; VIEWER_TOKEN="$(session 900000002)"; PLATFORM_TOKEN="$(session 900000005)"; PM_TOKEN="$(session 900000006)"
export ADMIN_TOKEN MAINT_TOKEN VIEWER_TOKEN PLATFORM_TOKEN PM_TOKEN

export AIDEV_SECRET_SUPPORT_E2E="fake-support-e2e-hmac-secret-01"

# E2E only, fake data, no real tokens; tests must NOT click buttons that call Sentry externally.
(cd "$ROOT/apps/api" && APPROVAL_POLICY_FILE="$ROOT/policies/approval-policy.yaml" PORT=$API_PORT PUBLIC_BASE_URL="$BASE_URL" GITHUB_OAUTH_CLIENT_ID=Iv1.e2efakeclient GITHUB_OAUTH_CLIENT_SECRET=fake-secret-e2e-only-0000000 TRUSTED_PROXY_IPS=127.0.0.1 SUPPORT_GATEWAY_ENABLED=true SUPPORT_EVIDENCE_CONNECTORS_ENABLED=true SUPPORT_RETENTION_ENABLED=true WEBAUTHN_RP_ID=localhost WEBAUTHN_RP_NAME="AI Dev Team E2E" WEBAUTHN_ORIGIN="$BASE_URL" node dist/main.js >/tmp/e2e-api.log 2>&1) & pids+=($!)
(cd "$ROOT/apps/web/.next/standalone" && PORT=$WEB_PORT HOSTNAME=127.0.0.1 API_INTERNAL_URL="http://127.0.0.1:$API_PORT" node apps/web/server.js >/tmp/e2e-web.log 2>&1) & pids+=($!)
for _ in $(seq 1 30); do curl -fs "http://127.0.0.1:$API_PORT/health/ready" >/dev/null && curl -fs "http://127.0.0.1:$WEB_PORT/health" >/dev/null && break; sleep 1; done

status=0
if [ -n "${DOC_CAPTURE_OUT:-}" ]; then
  echo "== doc-capture (${DOC_CAPTURE_PLAN:-docs/operations/capture-plans/seed_demo_v1.json})"
  # P9-03E: fake release manifest so /approvals renders masked digests (existing admin CLI, fake data only).
  node "$ROOT/packages/db/dist/admin-cli.js" release manifest create org-test-a example-project "$ROOT/scripts/doc-capture/demo-release-manifest.json" 900000001 >/dev/null
  DOC_CAPTURE_VARS_JSON="$(node "$ROOT/scripts/doc-capture/seed-demo-vars.mjs" --base-url "$BASE_URL" --session-cookie-from-env ADMIN_TOKEN --project-member-github-id 900000006)"
  read_var() { printf '%s' "$DOC_CAPTURE_VARS_JSON" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); process.stdout.write(String(d[process.argv[1]] || ''))" "$1"; }
  CAP_TASK_NUMBER="$(read_var taskNumber)"
  CAP_RUN_ID="$(read_var runId)"
  CAP_TICKET_ID="$(read_var ticketId)"
  node "$ROOT/scripts/doc-capture/run-capture.mjs" \
    --plan "${DOC_CAPTURE_PLAN:-$ROOT/docs/operations/capture-plans/seed_demo_v1.json}" \
    --base-url "$BASE_URL" \
    --out "$DOC_CAPTURE_OUT" \
    --release-version "$DOC_CAPTURE_RELEASE_VERSION" \
    --release-sha "$DOC_CAPTURE_RELEASE_SHA" \
    --session-cookie-from-env ADMIN_TOKEN \
    --var "taskNumber=$CAP_TASK_NUMBER" \
    --var "runId=$CAP_RUN_ID" \
    --var "ticketId=$CAP_TICKET_ID" || status=$?
  exit $status
fi
# E2E_ONLY="a b" runs only tests/e2e/<a>.e2e.cjs, <b>.e2e.cjs (in that order) — for debugging.
if [ -n "${E2E_ONLY:-}" ]; then files=(); for n in $E2E_ONLY; do files+=("$ROOT/tests/e2e/$n.e2e.cjs"); done; else files=("$ROOT"/tests/e2e/*.e2e.cjs); fi
for t in "${files[@]}"; do echo "== $(basename "$t")"; node "$t" || status=1; done
exit $status
