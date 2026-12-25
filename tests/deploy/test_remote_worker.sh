#!/usr/bin/env bash
# Tests for the D6-4d remote worker install: script argument validation and dry-run plan, systemd unit and env
# template static checks. No docker daemon, systemd or root needed. Test data is fake ("example-org").
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SCRIPT="$ROOT/deploy/runner/install-remote-worker.sh"
UNIT="$ROOT/deploy/runner/aidevteam-remote-worker.service"
ENV_EXAMPLE="$ROOT/deploy/runner/remote-worker.env.example"
DOCKERFILE="$ROOT/deploy/runner/Dockerfile"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
export RUNNER_HOME="$TMP/opt" RUNNER_DATA="$TMP/srv" RUNNER_ETC="$TMP/etc" SYSTEMD_DIR="$TMP/systemd"

D1="sha256:$(printf 'a%.0s' {1..64})"
API="ghcr.io/example-org/aidevteam-api@$D1"

pass=0; fail=0
ok()  { echo "PASS  $1"; pass=$((pass + 1)); }
bad() { echo "FAIL  $1"; [ $# -gt 1 ] && echo "$2" | sed 's/^/      /'; fail=$((fail + 1)); }
expect() { # name, expected_exit, expected_substring, args...
  local name="$1" want="$2" needle="$3"; shift 3
  local out code
  out="$(bash "$SCRIPT" "$@" 2>&1)"; code=$?
  if [ "$code" -eq "$want" ] && grep -qF -- "$needle" <<<"$out"; then ok "$name"; else bad "$name (exit=$code want=$want, missing: $needle)" "$out"; fi
}

# ---------- install script ----------
RUNNER_IMG="ghcr.io/example-org/aidevteam-runner@$D1"
expect "dry-run plan extracts app from the digest-pinned api image" 0 "DRY-RUN: docker create $API" --image "$API" --dry-run
expect "dry-run with --sdk-image copies JS-only SDK from runner image" 0 "DRY-RUN: docker create $RUNNER_IMG -> docker cp JS-only @anthropic-ai/claude-agent-sdk" --image "$API" --sdk-image "$RUNNER_IMG" --dry-run
expect "rejects tag-only --sdk-image"             2 "tags refused" --image "$API" --sdk-image "ghcr.io/example-org/aidevteam-runner:latest" --dry-run
expect "dry-run installs the systemd unit"       0 "$TMP/systemd/aidevteam-remote-worker.service" --image "$API" --dry-run
expect "dry-run adds the service user to docker" 0 "DRY-RUN: usermod -aG docker aidevrunner" --image "$API" --dry-run
expect "dry-run points current at the release"   0 "$TMP/opt/releases/aaaaaaaaaaaa" --image "$API" --dry-run
expect "dry-run never starts the service"        0 "service NOT started" --image "$API" --dry-run
expect "requires --image"                        2 "--image is required" --dry-run
expect "rejects tags"                            2 "tags refused" --image "ghcr.io/example-org/aidevteam-api:latest" --dry-run
expect "rejects other images"                    2 "tags refused" --image "ghcr.io/example-org/aidevteam-web@$D1" --dry-run
expect "rejects other registries"                2 "tags refused" --image "docker.io/example-org/aidevteam-api@$D1" --dry-run
expect "rejects injection in image"              2 "tags refused" --image "$API;id" --dry-run
expect "rejects unknown argument"                2 "unknown argument" --force
out="$(RUNNER_DATA='relative/dir' bash "$SCRIPT" --image "$API" --dry-run 2>&1)"; code=$?
if [ "$code" -eq 2 ] && grep -qF "RUNNER_DATA must be a safe absolute path" <<<"$out"; then ok "rejects relative data dir"; else bad "rejects relative data dir" "$out"; fi

# Existing env file is kept, never read or replaced.
mkdir -p "$TMP/etc"; printf 'CONTROL_CENTER_URL=https://kept.example.invalid\n' > "$TMP/etc/remote-worker.env"
out="$(bash "$SCRIPT" --image "$API" --dry-run 2>&1)"
if grep -qF "keep existing" <<<"$out" && ! grep -qF "remote-worker.env.example $TMP/etc/remote-worker.env" <<<"$out"; then ok "keeps an existing env file"; else bad "keeps an existing env file" "$out"; fi
rm -f "$TMP/etc/remote-worker.env"

# The script checks for setfacl (package acl) and never reads the token file or the env file contents.
if grep -q 'setfacl' "$SCRIPT" && grep -q 'acl' "$SCRIPT"; then ok "script checks for setfacl (package acl)"; else bad "script must check for setfacl (package acl)"; fi
if grep -nE '(cat|source|\.)[[:space:]]+["$]*\{?RUNNER_ETC' "$SCRIPT" | grep -v '^#' >/dev/null; then bad "script must not read files in RUNNER_ETC"; else ok "script does not read files in RUNNER_ETC"; fi
if grep -q 'worker-token' "$SCRIPT" && ! grep -nE '^[^#]*(cat|cp|install|chmod|chown)[^#]*worker-token' "$SCRIPT" >/dev/null; then ok "script does not touch the worker token file"; else bad "script must not touch the worker token file"; fi

# ---------- systemd unit ----------
has()  { grep -qE "$2" "$UNIT" && ok "unit: $1" || bad "unit: $1"; }
lacks(){ grep -qE "$2" "$UNIT" && bad "unit: $1" || ok "unit: $1"; }
has  "runs as the dedicated user"           '^User=aidevrunner$'
has  "joins docker group for the sandbox"   '^SupplementaryGroups=docker$'
has  "reads settings from EnvironmentFile"  '^EnvironmentFile=/etc/aidevteam-runner/remote-worker.env$'
has  "starts the remote worker entry point" '^ExecStart=/opt/aidevteam-runner/current/node /opt/aidevteam-runner/current/app/dist/remote-worker-main.js$'
has  "NoNewPrivileges"                      '^NoNewPrivileges=yes$'
has  "ProtectSystem=strict"                 '^ProtectSystem=strict$'
has  "writes only under the data dir"       '^ReadWritePaths=/srv/aidevteam-runner$'
has  "drains longer than the runner timeout" '^TimeoutStopSec=1000$'
lacks "no secrets in Environment="          '^Environment=.*(TOKEN|KEY|SECRET|PASSWORD|DATABASE_URL)'
lacks "does not run as root"                '^User=root'

# ---------- env template ----------
if grep -qE '^(DATABASE_URL|ANTHROPIC_API_KEY|GITHUB_APP_PRIVATE_KEY_FILE|WORKER_API_TOKEN)=' "$ENV_EXAMPLE"; then
  bad "env template has no Control Center secrets"
else
  ok "env template has no Control Center secrets"
fi
for kv in 'WORKER_REMOTE_PUBLISH_ENABLED=false' 'CODING_TEST_SANDBOX_ENABLED=false' 'CODING_TEST_NETWORK=none' 'CODING_TEST_USERNS_UID_BASE=' 'WORKER_API_TOKEN_FILE=/etc/aidevteam-runner/worker-token' 'SDK_AGENT_ENABLED=false' 'SDK_AGENT_IMAGE=' 'SDK_AGENT_NETWORK=none' 'SDK_AGENT_RELAY_SOCKET_DIR=' 'SDK_AGENT_RELAY_PORT=18080'; do
  grep -qxF "$kv" "$ENV_EXAMPLE" && ok "env template: $kv" || bad "env template: $kv"
done
grep -qE '^CONTROL_CENTER_URL=https://[a-z.-]+\.invalid(/api)?$' "$ENV_EXAMPLE" && ok "env template uses a placeholder URL" || bad "env template uses a placeholder URL"

# ---------- test image ----------
grep -qE '^ARG NODE_IMAGE=node:[0-9.]+-bookworm-slim@sha256:[0-9a-f]{64}$' "$DOCKERFILE" && ok "test image base is pinned by digest" || bad "test image base is pinned by digest"
grep -qF 'corepack prepare pnpm@10.34.9 --activate' "$DOCKERFILE" && ok "test image prepares the repo's pnpm" || bad "test image prepares the repo's pnpm"
pm="$(grep -oE '"packageManager": *"pnpm@[0-9.]+"' "$ROOT/package.json" | grep -oE '[0-9]+\.[0-9]+\.[0-9]+')"
grep -qF "pnpm@$pm" "$DOCKERFILE" && ok "test image pnpm matches package.json ($pm)" || bad "test image pnpm matches package.json ($pm)"
grep -qF '@anthropic-ai/claude-agent-sdk@0.3.355' "$DOCKERFILE" && ok "runner image pins @anthropic-ai/claude-agent-sdk@0.3.355" || bad "runner image pins @anthropic-ai/claude-agent-sdk@0.3.355"
grep -v -E '^\s*#' "$DOCKERFILE" | grep -qF -- '--omit=optional' && { bad "runner image must not pass --omit=optional"; } || ok "runner image does not pass --omit=optional"
grep -qF 'sdk-relay-entrypoint.mjs' "$DOCKERFILE" && grep -qF '/usr/local/bin/sdk-relay' "$DOCKERFILE" && grep -qF '/run/sdk-relay' "$DOCKERFILE" && ok "runner image installs sdk-relay entrypoint and /run/sdk-relay" || bad "runner image missing sdk-relay entrypoint"

echo "---"
echo "passed=$pass failed=$fail"
[ "$fail" -eq 0 ]
