#!/usr/bin/env bash
# Tests for .github/scripts/changes.sh (path filter for ci.yml and build-image.yml).
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SCRIPT="$ROOT/.github/scripts/changes.sh"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT

pass=0; fail=0

expect_out() { # name, want, stdin, args...
  local name="$1" want="$2" input="$3"; shift 3
  local got code
  got="$(printf '%s' "$input" | bash "$SCRIPT" "$@" 2>&1)"; code=$?
  got="${got%$'\r'}"
  if [ "$code" -eq 0 ] && [ "$got" = "$want" ]; then
    echo "PASS  $name"; pass=$((pass + 1))
  else
    echo "FAIL  $name (exit=$code got='$got' want='$want')"; fail=$((fail + 1))
  fi
}

# CI mode (default)
expect_out "docs only -> false"                   "false" $'docs/README.md\ndocs/operations/CI.md\n'
expect_out "apps file -> true"                   "true"  $'docs/README.md\napps/api/x.ts\n'
expect_out "packages file -> true"               "true"  $'packages/contracts/src/index.ts\n'
expect_out "tests/e2e file -> true"              "true"  $'tests/e2e/login.e2e.cjs\n'
expect_out "pnpm-lock.yaml -> true"              "true"  $'pnpm-lock.yaml\n'
expect_out "package.json -> true"                "true"  $'package.json\n'
expect_out "pnpm-workspace.yaml -> true"         "true"  $'pnpm-workspace.yaml\n'
expect_out ".nvmrc -> true"                      "true"  $'.nvmrc\n'
expect_out "ci.yml -> true"                      "true"  $'.github/workflows/ci.yml\n'
expect_out "empty stdin -> true (fail-safe)"     "true"  ""
expect_out "blank lines only -> true (fail-safe)" "true" $'\n\n'
expect_out "docs path with spaces -> false"      "false" $'docs/my design doc.md\ndocs/release notes/01.md\n'
expect_out "apps path with spaces -> true"       "true"  $'docs/my doc.md\napps/api/my file.ts\n'

# Error / fail-safe cases via --diff
expect_out "diff with missing sha -> true"       "true"  "" --mode ci --diff "0000000000000000000000000000000000000000" "HEAD"
expect_out "diff with invalid ref -> true"       "true"  "" --mode ci --diff "nonexistent_ref_xyz" "HEAD"
expect_out "unknown mode -> true (fail-safe)"    "true"  $'docs/README.md\n' --mode unknown

# Image mode (--mode image for build-image.yml)
expect_out "image: docs only -> false"           "false" $'docs/operations/CI.md\n' --mode image
expect_out "image: docs Dockerfile note -> false" "false" $'docs/Dockerfile-guide.md\n' --mode image
expect_out "image: deploy file -> true"          "true"  $'deploy/smoke.sh\n' --mode image
expect_out "image: Dockerfile -> true"           "true"  $'Dockerfile\n' --mode image
expect_out "image: apps/api/Dockerfile -> true"  "true"  $'apps/api/Dockerfile\n' --mode image
expect_out "image: custom.Dockerfile -> true"    "true"  $'infra/custom.Dockerfile\n' --mode image
expect_out "image: pnpm-lock.yaml -> true"       "true"  $'pnpm-lock.yaml\n' --mode image
expect_out "image: build-image.yml -> true"      "true"  $'.github/workflows/build-image.yml\n' --mode image
expect_out "image: empty stdin -> true"          "true"  "" --mode image

echo "---"
echo "passed=$pass failed=$fail"
[ "$fail" -eq 0 ]
