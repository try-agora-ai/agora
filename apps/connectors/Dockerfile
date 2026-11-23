# syntax=docker/dockerfile:1
# Build context: the repository root.
#   docker build -f apps/connectors/Dockerfile -t agora-connectors .
# Bun installs and bundles; Node runs (ADR-0019), as in the run worker. Debian (glibc) in every stage, not alpine:
# Temporal's native binary is built for glibc only (spike #7).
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
COPY apps/connectors apps/connectors
# The workflows bundled ahead, and the entry bundled with everything but @temporalio/* and pg: the worker loads
# Temporal's native binary from disk, and pg stays out so its instrumentation patches it as it loads (ADR-0033).
RUN bun run --cwd apps/connectors build

# The service's production dependencies, from the same lockfile. Only @temporalio/* and pg are read from here.
FROM manifests AS deps
RUN bun install --frozen-lockfile --production --filter @agora/connectors
COPY apps/run-worker/prune-dependencies.ts apps/run-worker/
RUN node apps/run-worker/prune-dependencies.ts . apps/connectors/node_modules/@temporalio/* apps/connectors/node_modules/pg

FROM node:24-slim@sha256:a5f4366e834695d5f363b920c104953a535d3a9864d1bdf74566a0ebe01daee5
# Temporal's native client reads the system CA certificates for TLS to Temporal Cloud, and node:24-slim has none
# (#189); the S3 client to the Railway bucket reads Node's own. Pinned like the images above; a Debian security update
# that drops it fails the build (#361). To find the current one, run on the base image above:
#   docker run --rm <image> sh -c 'apt-get update && apt-cache policy ca-certificates'
# and pin its "Candidate" here and in apps/run-worker/Dockerfile.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates=20250419~deb12u2 \
  && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /repo/node_modules ./node_modules
COPY --from=deps /repo/apps/connectors/node_modules ./apps/connectors/node_modules
COPY --from=build /repo/apps/connectors/dist ./apps/connectors/dist
# The migrations beside dist/, where the service looks for them at startup.
COPY apps/connectors/migrations ./apps/connectors/migrations
# The MIT notice of Dust, whose Notion connector the bundled code derives from (src/notion): it goes with every copy.
COPY apps/connectors/LICENSE-DUST ./apps/connectors/LICENSE-DUST
WORKDIR /app/apps/connectors
USER node
EXPOSE 3300
# The telemetry entry loads first (ADR-0033); without OTEL_EXPORTER_OTLP_ENDPOINT it starts nothing.
CMD ["node", "--enable-source-maps", "--import", "./dist/instrument.mjs", "dist/main.mjs"]
