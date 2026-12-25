# Image for running contract test commands (CODING_TEST_IMAGE) and sdk_agent CLI (SDK_AGENT_IMAGE)
# in gVisor (D6-5 / SDK-2c) on the runner VPS.
# Base pinned by digest: same node:24.22.3-bookworm-slim digest as apps/api/Dockerfile (resolved 25/11/2026).
# Build on a trusted machine/CI, push to a registry and use it only by digest (the worker refuses tags).
ARG NODE_IMAGE=node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
FROM ${NODE_IMAGE}

# Install minimal required packages (git, ca-certificates).
# Do not install curl, wget, sudo, ssh, or the container CLI.
RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# pnpm version from the root package.json (packageManager), prepared at build time so test runs with
# --network none do not need to download it. Shared, read-only corepack home for UID 10001.
ENV COREPACK_HOME=/opt/corepack
RUN corepack enable \
    && corepack prepare pnpm@10.34.9 --activate \
    && chmod -R a+rX /opt/corepack

# SDK-2c (ADR-013 §2.3): pinned @anthropic-ai/claude-agent-sdk@0.3.355 with optional platform binary
# (do NOT pass --omit=optional) inside the isolated runner image instead of apps/api production image.
RUN npm install --prefix /opt/sdk-agent --no-save --no-audit --no-fund @anthropic-ai/claude-agent-sdk@0.3.355 \
    && claude_bin="$(find /opt/sdk-agent/node_modules/@anthropic-ai -maxdepth 2 -type f -name claude | head -n 1)" \
    && test -n "$claude_bin" \
    && ln -s "$claude_bin" /usr/local/bin/claude \
    && chmod -R a+rX /opt/sdk-agent

# SDK-2d: loopback HTTP -> UDS relay entrypoint for --network none containers
COPY deploy/runner/sdk-relay-entrypoint.mjs /opt/sdk-agent/relay-entrypoint.mjs
RUN chmod 0755 /opt/sdk-agent/relay-entrypoint.mjs \
    && ln -s /opt/sdk-agent/relay-entrypoint.mjs /usr/local/bin/sdk-relay

# Create dedicated non-root runner user and group with UID/GID 10001
RUN groupadd -g 10001 runner \
    && useradd -u 10001 -g 10001 -m -s /bin/bash runner \
    && mkdir -p /workspace /run/sdk-relay \
    && chown -R 10001:10001 /workspace /run/sdk-relay

WORKDIR /workspace

# Runner processes run strictly as non-root UID 10001
USER 10001:10001
