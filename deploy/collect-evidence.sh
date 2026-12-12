#!/usr/bin/env bash
# collect-evidence.sh — read-only incident evidence collector run BY A HUMAN OPERATOR on the VPS.
#
# Collects into a new mode-700 evidence directory (files mode 600, owned by root):
#   - Last 200 lines of $DEPLOY_DIR/deploy.log
#   - `docker compose ps` (service, image, status)
#   - Last 200 lines of logs for api, web, notifier, worker (filtered for KEY=VALUE secrets)
#   - HTTP status codes from curl against HEALTH_URLS (never logs response bodies)
#   - IMAGE_* lines only from $DEPLOY_DIR/release.env and $DEPLOY_DIR/release.prev.env
#
# Forbidden:
#   - Never runs `docker inspect` or `env` / `printenv`
#   - Never reads app.env, .pgpass, or operator release-env

set -euo pipefail
umask 077

DEFAULT_DEPLOY_DIR=/opt/aidevteam
DEFAULT_PROJECT=aidevteam
DEPLOY_DIR="${DEPLOY_DIR:-$DEFAULT_DEPLOY_DIR}"
PROJECT="${COMPOSE_PROJECT:-$DEFAULT_PROJECT}"
COMPOSE_FILE="${COMPOSE_FILE:-$DEPLOY_DIR/compose.yaml}"
HOST_ENV="$DEPLOY_DIR/host.env"
RELEASE_ENV="$DEPLOY_DIR/release.env"
LOG_FILE="$DEPLOY_DIR/deploy.log"

HEALTH_RE='^https?://[A-Za-z0-9.:-]+(/[A-Za-z0-9._~/-]*)?$'

OUT_DIR=""
declare -a HEALTH_URL_LIST=()

die() { echo "ERROR: $*" >&2; exit 2; }
usage() { sed -n '2,15p' "$0"; }

filter_sensitive_output() {
  awk '{
    u = toupper($0)
    if (u ~ /(^|[[:space:]])(EXPORT[[:space:]]+)?[A-Z0-9_]*(PASSWORD|SECRET|TOKEN|KEY)[A-Z0-9_]*=/) next
    print
  }'
}

while [ $# -gt 0 ]; do
  case "$1" in
    --out)        [ $# -ge 2 ] || die "--out needs a value"; OUT_DIR="$2"; shift 2 ;;
    --health-url) [ $# -ge 2 ] || die "--health-url needs a value"; HEALTH_URL_LIST+=("$2"); shift 2 ;;
    -h|--help)    usage; exit 0 ;;
    *)            die "unknown argument: $1" ;;
  esac
done

[[ "$PROJECT" =~ ^[a-z0-9][a-z0-9_-]{0,62}$ ]] || die "invalid COMPOSE_PROJECT: $PROJECT"

if [ "${#HEALTH_URL_LIST[@]}" -eq 0 ] && [ -n "${HEALTH_URLS:-}" ]; then
  read -r -a HEALTH_URL_LIST <<< "$HEALTH_URLS"
fi
if [ "${#HEALTH_URL_LIST[@]}" -eq 0 ]; then
  HEALTH_URL_LIST=("http://127.0.0.1:3001/health/ready")
fi

for u in "${HEALTH_URL_LIST[@]}"; do
  [[ "$u" =~ $HEALTH_RE ]] || die "invalid health URL: $u"
done

command -v docker >/dev/null || die "docker not found"
command -v curl >/dev/null || die "curl not found"

if [ -n "$OUT_DIR" ]; then
  [[ "$OUT_DIR" != *$'\n'* && "$OUT_DIR" != *$'\r'* ]] || die "invalid --out"
  [ ! -L "$OUT_DIR" ] || die "--out must not be a symlink: $OUT_DIR"
  if [ -e "$OUT_DIR" ]; then
    [ -d "$OUT_DIR" ] || die "--out exists and is not a directory: $OUT_DIR"
    if [ -n "$(ls -A "$OUT_DIR" 2>/dev/null || true)" ]; then
      die "--out directory is not empty: $OUT_DIR"
    fi
  else
    mkdir -p "$OUT_DIR"
  fi
else
  ev_root="$DEPLOY_DIR/evidence"
  mkdir -p "$ev_root"
  chmod 700 "$ev_root"
  [ "$(id -u)" -eq 0 ] && chown 0:0 "$ev_root" 2>/dev/null || true
  ts="$(date -u +%Y%m%dT%H%M%SZ)"
  candidate="$ev_root/incident-$ts"
  if [ -e "$candidate" ]; then
    suffix=1
    while [ -e "${candidate}-${suffix}" ]; do
      suffix=$((suffix + 1))
    done
    candidate="${candidate}-${suffix}"
  fi
  mkdir -p "$candidate"
  OUT_DIR="$candidate"
fi

chmod 700 "$OUT_DIR"

# 1. Metadata
{
  printf 'timestamp_utc=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  printf 'deploy_dir=%s\n' "$DEPLOY_DIR"
  printf 'compose_project=%s\n' "$PROJECT"
} > "$OUT_DIR/meta.txt"

# 2. Last 200 lines of deploy.log
if [ -f "$LOG_FILE" ] && [ ! -L "$LOG_FILE" ]; then
  tail -n 200 "$LOG_FILE" | filter_sensitive_output > "$OUT_DIR/deploy.log" || true
else
  printf '# absent: deploy.log\n' > "$OUT_DIR/deploy.log"
fi

# 3. Compose env-file args (host.env + release.env only; never app.env)
declare -a compose_envs=()
if [ -f "$HOST_ENV" ] && [ ! -L "$HOST_ENV" ]; then
  compose_envs+=(--env-file "$HOST_ENV")
fi
if [ -f "$RELEASE_ENV" ] && [ ! -L "$RELEASE_ENV" ]; then
  compose_envs+=(--env-file "$RELEASE_ENV")
fi

# 4. docker compose ps
if [ -f "$COMPOSE_FILE" ]; then
  docker compose --project-name "$PROJECT" "${compose_envs[@]}" -f "$COMPOSE_FILE" \
    ps --format 'table {{.Service}}\t{{.Image}}\t{{.Status}}' > "$OUT_DIR/compose-ps.txt" 2>&1 || true
else
  printf '# absent: %s\n' "$COMPOSE_FILE" > "$OUT_DIR/compose-ps.txt"
fi

# 5. Last 200 lines of container logs for api, web, notifier, worker (filtered)
for svc in api web notifier worker; do
  if [ -f "$COMPOSE_FILE" ]; then
    docker compose --project-name "$PROJECT" "${compose_envs[@]}" -f "$COMPOSE_FILE" \
      logs --no-color --tail=200 "$svc" 2>&1 | filter_sensitive_output > "$OUT_DIR/${svc}.log" || true
  else
    printf '# absent compose file for %s\n' "$svc" > "$OUT_DIR/${svc}.log"
  fi
done

# 6. Health URLs via curl (status code only, never log bodies)
: > "$OUT_DIR/health.txt"
for u in "${HEALTH_URL_LIST[@]}"; do
  rc=0
  status="$(curl -sS --max-time 10 --proto =http,https --max-redirs 0 -o /dev/null -w '%{http_code}' "$u" 2>/dev/null)" || rc=$?
  printf 'url=%s status=%s curl_exit=%s\n' "$u" "${status:-000}" "$rc" >> "$OUT_DIR/health.txt"
done

# 7. release.env & release.prev.env: IMAGE_* lines only
for name in release.env release.prev.env; do
  src="$DEPLOY_DIR/$name"
  dst="$OUT_DIR/$name"
  if [ -f "$src" ] && [ ! -L "$src" ]; then
    grep -E '^IMAGE_[A-Z0-9_]+=' "$src" | filter_sensitive_output > "$dst" || true
  else
    printf '# absent: %s\n' "$name" > "$dst"
  fi
done

# 8. Lock down file permissions & ownership
for f in "$OUT_DIR"/*; do
  [ -f "$f" ] && chmod 600 "$f"
done
if [ "$(id -u)" -eq 0 ]; then
  chown -R 0:0 "$OUT_DIR" 2>/dev/null || true
fi

echo "Evidence collected: $OUT_DIR"
