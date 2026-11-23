# syntax=docker/dockerfile:1
# Build context: the repository root.
#   docker build -f apps/run-worker/Dockerfile -t agora-run-worker .
# Bun installs and bundles; Node runs (ADR-0019). The version is the one in `packageManager` of package.json.
# Debian (glibc) in every stage, not alpine: Temporal's native binary is built for glibc only, and on musl it does not
# load (spike #7).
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
COPY apps/run-worker apps/run-worker
# The workflows bundled ahead, and the entry bundled with everything but @temporalio/*: the worker resolves files of
# its own package and loads its native binary from disk, so it cannot be one file like the API (#18, item 14).
RUN bun run --cwd apps/run-worker build

# The worker's production dependencies, from the same lockfile. Only @temporalio/* is read from here at run time.
FROM manifests AS deps
RUN bun install --frozen-lockfile --production --filter @agora/run-worker
COPY apps/run-worker/prune-dependencies.ts apps/run-worker/
RUN node apps/run-worker/prune-dependencies.ts . apps/run-worker/node_modules/@temporalio/*

FROM node:24-slim@sha256:a5f4366e834695d5f363b920c104953a535d3a9864d1bdf74566a0ebe01daee5
# Temporal's native client reads the system CA certificates for TLS to Temporal Cloud, and node:24-slim has none
# (#189). The version is pinned like the images above; a Debian security update that drops it fails the build (#361).
# To find the current one, run on the base image above:
#   docker run --rm <image> sh -c 'apt-get update && apt-cache policy ca-certificates'
# and pin its "Candidate" here and in apps/connectors/Dockerfile.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates=20250419~deb12u2 \
  && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /repo/node_modules ./node_modules
COPY --from=deps /repo/apps/run-worker/node_modules ./apps/run-worker/node_modules
COPY --from=build /repo/apps/run-worker/dist ./apps/run-worker/dist
# The usage help that the "Agora help" Skill reads, from disk and without the network (ADR-0083).
COPY --from=build /repo/apps/run-worker/help ./apps/run-worker/help
WORKDIR /app/apps/run-worker
USER node
# The telemetry entry loads first (ADR-0033); without OTEL_EXPORTER_OTLP_ENDPOINT it starts nothing.
CMD ["node", "--enable-source-maps", "--import", "./dist/instrument.mjs", "dist/main.mjs"]
