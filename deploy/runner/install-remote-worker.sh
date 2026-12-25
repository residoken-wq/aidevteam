#!/usr/bin/env bash
# install-remote-worker.sh — run BY A HUMAN OPERATOR, as root, on the runner VPS (D-6 slice D6-4d).
# Installs the remote coding worker as a systemd service on the host. It does NOT start the service.
#
# What it does:
#   1. Checks prerequisites (docker, git, setfacl, systemctl, useradd) and the image reference (digest only).
#   2. Creates the system user `aidevrunner` (member of `docker`) and the data directories.
#   3. Extracts /app and the node binary from the Control Center api image (it already contains
#      dist/remote-worker-main.js) into /opt/aidevteam-runner/releases/<digest12>, then points `current` at it.
#   4. Installs the systemd unit and, only if missing, the env template. It never reads or overwrites
#      the env file and never touches the worker token file.
#
# Usage:
#   install-remote-worker.sh --image ghcr.io/<owner>/aidevteam-api@sha256:<64 hex> [--sdk-image ghcr.io/<owner>/aidevteam-runner@sha256:<64 hex>] [--dry-run]
#
# Env (defaults in brackets; tests override them):
#   RUNNER_HOME [/opt/aidevteam-runner]  RUNNER_DATA [/srv/aidevteam-runner]  RUNNER_ETC [/etc/aidevteam-runner]
#   SYSTEMD_DIR [/etc/systemd/system]    RUNNER_USER [aidevrunner]
#
# After install (operator): write the worker token to $RUNNER_ETC/worker-token (0400, owner aidevrunner),
# edit $RUNNER_ETC/remote-worker.env, then `systemctl enable --now aidevteam-remote-worker`.
set -euo pipefail

usage() { sed -n '2,21p' "$0"; }

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
RUNNER_HOME="${RUNNER_HOME:-/opt/aidevteam-runner}"
RUNNER_DATA="${RUNNER_DATA:-/srv/aidevteam-runner}"
RUNNER_ETC="${RUNNER_ETC:-/etc/aidevteam-runner}"
SYSTEMD_DIR="${SYSTEMD_DIR:-/etc/systemd/system}"
RUNNER_USER="${RUNNER_USER:-aidevrunner}"
UNIT_NAME="aidevteam-remote-worker.service"

IMAGE=""
SDK_IMAGE=""
DRY_RUN=false
while [ $# -gt 0 ]; do
  case "$1" in
    --image) [ $# -ge 2 ] || { echo "ERROR: --image needs a value" >&2; exit 2; }; IMAGE="$2"; shift 2 ;;
    --sdk-image) [ $# -ge 2 ] || { echo "ERROR: --sdk-image needs a value" >&2; exit 2; }; SDK_IMAGE="$2"; shift 2 ;;
    --dry-run) DRY_RUN=true; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "ERROR: unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

# ---------- validation ----------
IMAGE_RE='^ghcr\.io/[a-z0-9][a-z0-9-]{0,38}/aidevteam-api@sha256:[0-9a-f]{64}$'
SDK_IMAGE_RE='^ghcr\.io/[a-z0-9][a-z0-9-]{0,38}/aidevteam-runner@sha256:[0-9a-f]{64}$'
if [ -z "$IMAGE" ]; then
  echo "ERROR: --image is required (ghcr.io/<owner>/aidevteam-api@sha256:<64 hex>)" >&2; exit 2
fi
if ! [[ "$IMAGE" =~ $IMAGE_RE ]]; then
  echo "ERROR: --image must be the api image pinned by digest (ghcr.io/<owner>/aidevteam-api@sha256:<64 hex>); tags refused" >&2
  exit 2
fi
if [ -n "$SDK_IMAGE" ] && ! [[ "$SDK_IMAGE" =~ $SDK_IMAGE_RE ]]; then
  echo "ERROR: --sdk-image must be the runner image pinned by digest (ghcr.io/<owner>/aidevteam-runner@sha256:<64 hex>); tags refused" >&2
  exit 2
fi
for var in RUNNER_HOME RUNNER_DATA RUNNER_ETC SYSTEMD_DIR; do
  val="${!var}"
  if ! [[ "$val" =~ ^/[A-Za-z0-9._/-]+$ ]] || [[ "$val" == *..* ]]; then
    echo "ERROR: $var must be a safe absolute path" >&2; exit 2
  fi
done
if ! [[ "$RUNNER_USER" =~ ^[a-z_][a-z0-9_-]{0,31}$ ]]; then
  echo "ERROR: RUNNER_USER is not a valid user name" >&2; exit 2
fi
for f in "$SCRIPT_DIR/$UNIT_NAME" "$SCRIPT_DIR/remote-worker.env.example"; do
  [ -f "$f" ] || { echo "ERROR: missing $(basename "$f") next to this script" >&2; exit 2; }
done

DIGEST12="$(printf '%s' "${IMAGE##*sha256:}" | cut -c1-12)"
RELEASE="$RUNNER_HOME/releases/$DIGEST12"

run() {
  if $DRY_RUN; then
    printf 'DRY-RUN:'; printf ' %q' "$@"; printf '\n'
  else
    "$@"
  fi
}

if ! $DRY_RUN; then
  [ "$(id -u)" -eq 0 ] || { echo "ERROR: run as root" >&2; exit 2; }
  for cmd in docker git systemctl useradd usermod install; do
    command -v "$cmd" >/dev/null 2>&1 || { echo "ERROR: required command not found: $cmd" >&2; exit 3; }
  done
  command -v setfacl >/dev/null 2>&1 || {
    echo "ERROR: required command not found: setfacl (install package 'acl')" >&2; exit 3
  }
  # The worker launches test containers with --runtime runsc; refuse to install without it.
  docker info --format '{{json .Runtimes}}' | grep -q '"runsc"' || {
    echo "ERROR: docker runtime 'runsc' (gVisor) is not registered; follow RUNNER_ISOLATION.md steps 1-2" >&2; exit 3
  }
fi

# ---------- user and directories ----------
if $DRY_RUN || ! id -u "$RUNNER_USER" >/dev/null 2>&1; then
  run useradd --system --home-dir "$RUNNER_DATA" --no-create-home --shell /usr/sbin/nologin "$RUNNER_USER"
fi
run usermod -aG docker "$RUNNER_USER"
run install -d -m 0750 -o "$RUNNER_USER" -g "$RUNNER_USER" "$RUNNER_DATA" "$RUNNER_DATA/repos" "$RUNNER_DATA/worktrees"
run install -d -m 0755 -o root -g root "$RUNNER_HOME" "$RUNNER_HOME/releases"
run install -d -m 0750 -o root -g "$RUNNER_USER" "$RUNNER_ETC"

# ---------- extract the app and node from the api image ----------
if $DRY_RUN; then
  echo "DRY-RUN: docker create $IMAGE -> docker cp /app and /usr/local/bin/node into $RELEASE"
else
  rm -rf "$RELEASE.tmp"
  install -d -m 0755 "$RELEASE.tmp"
  cid="$(docker create "$IMAGE")"
  trap 'docker rm -f "$cid" >/dev/null 2>&1 || true' EXIT
  docker cp "$cid:/app" "$RELEASE.tmp/app"
  docker cp "$cid:/usr/local/bin/node" "$RELEASE.tmp/node"
  docker rm -f "$cid" >/dev/null
  trap - EXIT
  [ -f "$RELEASE.tmp/app/dist/remote-worker-main.js" ] || { echo "ERROR: image has no dist/remote-worker-main.js" >&2; exit 4; }
  chown -R root:root "$RELEASE.tmp"
  chmod -R go-w "$RELEASE.tmp"
  if [ -n "$SDK_IMAGE" ]; then
    sdk_cid="$(docker create "$SDK_IMAGE")"
    trap 'docker rm -f "$sdk_cid" >/dev/null 2>&1 || true' EXIT
    install -d -m 0755 "$RELEASE.tmp/app/node_modules/@anthropic-ai"
    # Copy only the JS SDK control package; the native claude binary stays inside the gVisor container image.
    docker cp "$sdk_cid:/opt/sdk-agent/node_modules/@anthropic-ai/claude-agent-sdk" "$RELEASE.tmp/app/node_modules/@anthropic-ai/claude-agent-sdk"
    docker rm -f "$sdk_cid" >/dev/null
    trap - EXIT
    chown -R root:root "$RELEASE.tmp/app/node_modules/@anthropic-ai"
    chmod -R go-w "$RELEASE.tmp/app/node_modules/@anthropic-ai"
  fi
  rm -rf "$RELEASE"
  mv "$RELEASE.tmp" "$RELEASE"
fi
if $DRY_RUN && [ -n "$SDK_IMAGE" ]; then
  echo "DRY-RUN: docker create $SDK_IMAGE -> docker cp JS-only @anthropic-ai/claude-agent-sdk (no native binary) into $RELEASE/app/node_modules/@anthropic-ai"
fi
run ln -sfn "$RELEASE" "$RUNNER_HOME/current"

# ---------- systemd unit and env template ----------
run install -m 0644 -o root -g root "$SCRIPT_DIR/$UNIT_NAME" "$SYSTEMD_DIR/$UNIT_NAME"
if [ -e "$RUNNER_ETC/remote-worker.env" ]; then
  echo "keep existing $RUNNER_ETC/remote-worker.env (not read, not changed)"
else
  run install -m 0640 -o root -g "$RUNNER_USER" "$SCRIPT_DIR/remote-worker.env.example" "$RUNNER_ETC/remote-worker.env"
fi
run systemctl daemon-reload

if ! $DRY_RUN; then
  printf '%s installed image=%s release=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$IMAGE" "$RELEASE" >> "$RUNNER_HOME/install.log"
fi

cat <<EOF
Installed (service NOT started). Next steps for the operator:
  1. Put the worker token in $RUNNER_ETC/worker-token (chown $RUNNER_USER, chmod 0400).
     Control Center gets only its SHA-256 in WORKER_API_TOKEN_SHA256.
  2. Edit $RUNNER_ETC/remote-worker.env (CONTROL_CENTER_URL, test image digest...).
  3. systemctl enable --now ${UNIT_NAME%.service}
  4. Run the checklist in docs/operations/RUNNER_ISOLATION.md §4 before enabling tests or publishing.
EOF
