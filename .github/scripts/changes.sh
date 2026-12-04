#!/usr/bin/env bash
# Compute whether app/image-related paths changed from a newline-delimited list on stdin (or git diff).
# Prints "true" or "false" to stdout. Fails safe to "true" when input is empty or diff cannot be determined.
set -uo pipefail

MODE="ci"
DIFF_BASE=""
DIFF_HEAD=""

while [ $# -gt 0 ]; do
  case "$1" in
    --mode)
      [ $# -ge 2 ] || { echo "true"; exit 0; }
      MODE="$2"
      shift 2
      ;;
    --diff)
      [ $# -ge 3 ] || { echo "true"; exit 0; }
      DIFF_BASE="$2"
      DIFF_HEAD="$3"
      shift 3
      ;;
    *)
      echo "true"
      exit 0
      ;;
  esac
done

filter_paths() {
  local mode="$1"
  local seen=0
  local matched="false"
  local path base

  while IFS= read -r path || [ -n "$path" ]; do
    path="${path%$'\r'}"
    [ -z "$path" ] && continue
    seen=$((seen + 1))

    case "$mode" in
      ci)
        case "$path" in
          apps/*|packages/*|tests/e2e/*|package.json|pnpm-lock.yaml|pnpm-workspace.yaml|.nvmrc|.github/workflows/ci.yml)
            matched="true"
            ;;
        esac
        ;;
      image)
        base="${path##*/}"
        case "$path" in
          apps/*|packages/*|deploy/*|pnpm-lock.yaml|package.json|pnpm-workspace.yaml|.npmrc|tsconfig.base.json|.github/workflows/build-image.yml)
            matched="true"
            ;;
          *)
            case "$base" in
              Dockerfile|Dockerfile.*|*.Dockerfile)
                matched="true"
                ;;
            esac
            ;;
        esac
        ;;
      *)
        echo "true"
        return 0
        ;;
    esac
  done

  if [ "$seen" -eq 0 ]; then
    echo "true"
    return 0
  fi

  echo "$matched"
}

if [ -n "$DIFF_BASE" ] || [ -n "$DIFF_HEAD" ]; then
  if [ -z "$DIFF_BASE" ] || [ -z "$DIFF_HEAD" ] || [[ "$DIFF_BASE" =~ ^0+$ ]]; then
    echo "true"
    exit 0
  fi
  if ! diff_out="$(git -c core.quotepath=false diff --name-only "${DIFF_BASE}...${DIFF_HEAD}" 2>/dev/null)"; then
    echo "true"
    exit 0
  fi
  printf '%s\n' "$diff_out" | filter_paths "$MODE"
  exit 0
fi

filter_paths "$MODE"
