# Base image for isolated worker runner.
# The image digest will be pinned during CI build (UNVERIFIED).
FROM node:24-bookworm-slim

# Install minimal required packages (git, ca-certificates).
# Do not install curl, wget, sudo, ssh, or docker.
RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Create dedicated non-root runner user and group with UID/GID 10001
RUN groupadd -g 10001 runner \
    && useradd -u 10001 -g 10001 -m -s /bin/bash runner \
    && mkdir -p /workspace \
    && chown -R 10001:10001 /workspace

WORKDIR /workspace

# Runner processes run strictly as non-root UID 10001
USER 10001:10001
