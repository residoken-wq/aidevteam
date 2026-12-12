# Image for running contract test commands in gVisor (D6-5) on the runner VPS: CODING_TEST_IMAGE.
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

# Create dedicated non-root runner user and group with UID/GID 10001
RUN groupadd -g 10001 runner \
    && useradd -u 10001 -g 10001 -m -s /bin/bash runner \
    && mkdir -p /workspace \
    && chown -R 10001:10001 /workspace

WORKDIR /workspace

# Runner processes run strictly as non-root UID 10001
USER 10001:10001
