# syntax=docker/dockerfile:1
# Build context: the repository root.
#   docker build -f apps/call-bridge/Dockerfile -t agora-call-bridge .
# Bun installs and bundles; Node runs (ADR-0019), as in the other services. Debian (glibc) in every stage, not alpine:
# the LiveKit client's native binary is built for glibc only (ADR-0140).
FROM oven/bun:1.4.3-slim@sha256:14a223fa35747ec728bce300ef85888bc5f7958164d15bbba6a54b22b52a3288 AS bun

FROM node:24-slim@sha256:a5f4366e834695d5f363b920c104953a535d3a9864d1bdf74566a0ebe01daee5 AS manifests
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /repo
COPY package.json bun.lock ./
COPY apps/api/package.json apps/api/
COPY apps/call-bridge/package.json apps/call-bridge/
COPY apps/connectors/package.json apps/connectors/
COPY apps/meeting-gateway/package.json apps/meeting-gateway/
COPY apps/meeting-gateway/vendor/vibeconferencing-calls/package.json apps/meeting-gateway/vendor/vibeconferencing-calls/
COPY apps/run-worker/package.json apps/run-worker/
COPY apps/web/package.json apps/web/
COPY packages/contracts/package.json packages/contracts/
COPY packages/domain/package.json packages/domain/
COPY packages/telemetry/package.json packages/telemetry/

FROM manifests AS build
RUN bun install --frozen-lockfile
COPY tsconfig.base.json ./
COPY packages packages
COPY apps/call-bridge apps/call-bridge
# The entry bundled with everything but @livekit/*: the client loads its native binary from disk.
RUN bun run --cwd apps/call-bridge build

# The service's production dependencies, from the same lockfile. Only @livekit/* is read from here.
FROM manifests AS deps
RUN bun install --frozen-lockfile --production --filter @agora/call-bridge
COPY apps/run-worker/prune-dependencies.ts apps/run-worker/
RUN node apps/run-worker/prune-dependencies.ts . apps/call-bridge/node_modules/@livekit/*

FROM node:24-slim@sha256:a5f4366e834695d5f363b920c104953a535d3a9864d1bdf74566a0ebe01daee5
# The LiveKit client reaches the media server over TLS (wss://) with the system CA certificates, and node:24-slim has
# none. Pinned as in apps/connectors/Dockerfile, where the way to find the current one is.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates=20250419~deb12u2 \
  && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /repo/node_modules ./node_modules
COPY --from=deps /repo/apps/call-bridge/node_modules ./apps/call-bridge/node_modules
COPY --from=build /repo/apps/call-bridge/dist ./apps/call-bridge/dist
WORKDIR /app/apps/call-bridge
USER node
# The telemetry entry loads first (ADR-0033); without OTEL_EXPORTER_OTLP_ENDPOINT it starts nothing.
CMD ["node", "--enable-source-maps", "--import", "./dist/instrument.mjs", "dist/main.mjs"]
