# Your own Hermes fork works too: build its image first and pass it here
# (scripts/build-unraid-image.sh, docs/unraid.md).
# nousresearch/hermes-agent:latest-desktop also works: it already has the agents'
# screen (TigerVNC + Xfce, about 0.85 GB more); with :latest, Studio installs it on demand.
ARG BASE_IMAGE=nousresearch/hermes-agent:latest
FROM ${BASE_IMAGE} AS runtime

ARG NODE_VERSION=24.22.1

USER root

RUN apt-get update && apt-get install -y --no-install-recommends \
    adb \
    ca-certificates \
    curl \
    ffmpeg \
    make \
    g++ \
    libkrb5-dev \
    && rm -rf /var/lib/apt/lists/*

RUN ARCH=$(dpkg --print-architecture) \
    && if [ "$ARCH" = "amd64" ]; then NODE_ARCH="x64"; else NODE_ARCH="$ARCH"; fi \
    && echo "Downloading Node.js v${NODE_VERSION} for ${NODE_ARCH}" \
    && curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${NODE_ARCH}.tar.gz" \
       -o /tmp/node.tar.gz \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
       /usr/local/bin/node /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
    && tar -xzf /tmp/node.tar.gz -C /usr/local --strip-components=1 \
    && rm -f /tmp/node.tar.gz \
    && node --version \
    && npm --version

# Docker command-line client only (no daemon): clean-room chats run their agent in a
# container on the host's Docker, reached through the mounted /var/run/docker.sock.
ARG DOCKER_CLI_VERSION=27.5.1
RUN ARCH=$(uname -m) \
    && curl -fsSL "https://download.docker.com/linux/static/stable/${ARCH}/docker-${DOCKER_CLI_VERSION}.tgz" -o /tmp/docker.tgz \
    && tar -xzf /tmp/docker.tgz -C /usr/local/bin --strip-components=1 docker/docker \
    && rm -f /tmp/docker.tgz \
    && docker --version

# markitdown (docs/markitdown.md): Markdown copies of attached PDFs and Office files for
# text-only models. Its own venv, so Hermes's Python stays untouched. INSTALL_MARKITDOWN=0
# skips it; a failed install only logs, and Studio then passes attachments as they are.
ARG INSTALL_MARKITDOWN=1
ARG MARKITDOWN_VERSION=0.1.9
RUN if [ "$INSTALL_MARKITDOWN" = "1" ]; then \
      (python3 -m venv /opt/markitdown \
       && /opt/markitdown/bin/pip install --no-cache-dir "markitdown[pdf,docx,pptx,xlsx,xls,outlook]==${MARKITDOWN_VERSION}" \
       && ln -sf /opt/markitdown/bin/markitdown /usr/local/bin/markitdown \
       && markitdown --version) || (echo "markitdown not installed" && rm -rf /opt/markitdown); \
    fi

# Build stage: dev dependencies, npm's cache and the build happen here; the image below
# only gets the built app with its production dependencies (about 1.5 GB smaller).
FROM runtime AS build
WORKDIR /app

COPY package*.json ./
# Increase Node.js memory limit to prevent OOM during build
ENV NODE_OPTIONS=--max-old-space-size=4096
RUN npm ci --ignore-scripts && npm rebuild node-pty && npm cache clean --force

COPY . .

RUN npm run build && npm prune --omit=dev && npm cache clean --force
RUN npm run verify:sharp-runtime

# Ithaca: the bash-first terminal agent (docs/ithaca.md), one static binary.
FROM golang:1.24.7 AS ithaca
WORKDIR /src
COPY packages/studio-cli/ .
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/ithaca ./cmd/ithaca

FROM runtime
WORKDIR /app
COPY --from=build /app /app
COPY --from=ithaca /out/ithaca /usr/local/bin/ithaca
# The old name, for scripts and habits from before the rename.
RUN ln -s ithaca /usr/local/bin/studio-cli
# studio-batch on PATH: several shell lookups in one tool call, for every agent (docs/bash-help.md).
RUN chmod 755 /app/dist/homelab-skills/bash-batch/scripts/studio-batch \
    && ln -sf /app/dist/homelab-skills/bash-batch/scripts/studio-batch /usr/local/bin/studio-batch
ENV NODE_OPTIONS=--max-old-space-size=4096

ENV NODE_ENV=production
ENV HOME=/home/agent
ENV HERMES_HOME=/home/agent/.hermes
ENV HERMES_WEB_UI_MANAGED_GATEWAY=1
ENV STUDIO_P2P_UDP_PORT_RANGE=50000-50127
# Runtime-installed coding agent CLIs inherit NPM_CONFIG_PREFIX and PATH from
# /app/bin/start-studio-all.sh based on the resolved Studio home directory.
ENV PATH=/opt/hermes/.venv/bin:$PATH

EXPOSE 6060
# Hermes Gadget WebSocket (ws://<host>:8765/gadget); publish it on the LAN only.
EXPOSE 8765
EXPOSE 50000-50127/udp

# 强制覆盖基础镜像的默认启动脚本，让镜像本身具备独立运行的能力
# Root by default; PUID/PGID run Studio and Hermes as that user instead (docs/unraid.md).
ENTRYPOINT ["/app/bin/studio-entrypoint.sh"]
CMD []
