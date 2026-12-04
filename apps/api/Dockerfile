# syntax=docker/dockerfile:1
# Build context: the repository root.
#   docker build -f apps/api/Dockerfile -t agora-api .
# Bun installs and bundles; Node runs (ADR-0019). The version is the one in `packageManager` of package.json.
FROM oven/bun:1.4.5-alpine@sha256:da816670775f4c2b4e990b6b1847cf5540dcdc721a42033dd331ce7a88ba6a3b AS bun

# The build stage is Node with the Bun binary, not the Bun image: there `node` is Bun itself, and the tools the
# build runs (Vite, for the web) must run on Node.
FROM node:24-alpine@sha256:44fce696f38ba8c987c4db89954051000bbd05ffd8d8659ba15ed4a8602e937f AS build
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
RUN bun install --frozen-lockfile
COPY tsconfig.base.json ./
COPY packages packages
COPY apps/api apps/api
COPY scripts/copy-package-closure.mjs scripts/
RUN bun run --cwd apps/api build
# ADR-0033: pg stays out of the bundle, so the pg instrumentation can patch it as it loads; it runs from node_modules.
RUN node scripts/copy-package-closure.mjs packages/domain apps/api/runtime pg

FROM node:24-alpine@sha256:44fce696f38ba8c987c4db89954051000bbd05ffd8d8659ba15ed4a8602e937f
ENV NODE_ENV=production
# In the image the migrations sit next to the bundle; `node dist/migrate.mjs` applies them.
ENV MIGRATIONS_DIR=/app/migrations
WORKDIR /app
COPY --from=build /repo/apps/api/dist ./dist
COPY --from=build /repo/apps/api/runtime/node_modules ./node_modules
COPY --from=build /repo/packages/domain/migrations ./migrations
USER node
EXPOSE 3000
# The telemetry entry loads first (ADR-0033); without OTEL_EXPORTER_OTLP_ENDPOINT it starts nothing.
CMD ["node", "--enable-source-maps", "--import", "./dist/instrument.mjs", "dist/main.mjs"]
