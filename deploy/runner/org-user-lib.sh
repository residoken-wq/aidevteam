# Shared Linux user-naming helper for per-org runner scripts (MO-10b).
# Sourced by deploy/runner/add-org-runner.sh and deploy/runner/preflight.sh.
# Keep the derivation rule identical to docs/operations/RUNNER_PER_ORG.md.

# Computes the deterministic per-org Linux system user/group name (<= 32 chars).
#   - len(slug) <= 20: "aidevrunner-<slug>" (matches User=aidevrunner-%i in the unit template)
#   - len(slug) >  20: "adr-<prefix>-<hash6>" where prefix is first 21 chars of slug with
#                      trailing '-' stripped and hash6 is first 6 hex chars of SHA-256(slug).
org_linux_user() {
  local slug="$1"
  local org_re='^[a-z0-9][a-z0-9-]{1,62}$'
  local user_re='^[a-z_][a-z0-9_-]{0,31}$'
  if ! [[ "$slug" =~ $org_re ]]; then
    return 1
  fi

  local candidate
  if [ "${#slug}" -le 20 ]; then
    candidate="aidevrunner-${slug}"
  else
    local digest_out=""
    if command -v sha256sum >/dev/null 2>&1; then
      digest_out="$(printf '%s' "$slug" | sha256sum)"
    elif command -v shasum >/dev/null 2>&1; then
      digest_out="$(printf '%s' "$slug" | shasum -a 256)"
    elif command -v openssl >/dev/null 2>&1; then
      digest_out="$(printf '%s' "$slug" | openssl dgst -sha256 -r)"
    else
      echo "ERROR: sha256sum/shasum/openssl required to derive per-org user name" >&2
      return 1
    fi
    local hash6="${digest_out%% *}"
    hash6="${hash6:0:6}"
    if ! [[ "$hash6" =~ ^[0-9a-f]{6}$ ]]; then
      echo "ERROR: failed to compute 6-hex SHA-256 suffix for org slug" >&2
      return 1
    fi
    local prefix="${slug:0:21}"
    while [[ "$prefix" == *- ]]; do
      prefix="${prefix%-}"
    done
    [ -n "$prefix" ] || prefix="org"
    candidate="adr-${prefix}-${hash6}"
  fi

  if [ "${#candidate}" -gt 32 ] || ! [[ "$candidate" =~ $user_re ]]; then
    echo "ERROR: derived Linux user '$candidate' exceeds 32 chars or is invalid" >&2
    return 1
  fi
  printf '%s\n' "$candidate"
}
