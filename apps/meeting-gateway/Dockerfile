# syntax=docker/dockerfile:1
# Build context: the repository root.
#   docker build -f apps/meeting-gateway/Dockerfile -t agora-meeting-gateway .
# Bun installs and bundles; Node runs (ADR-0019), as in the other services. Debian (glibc), not alpine: the LiveKit
# client's native binary is built for glibc only (ADR-0140), and Google Chrome ships for Debian.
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
COPY apps/meeting-gateway apps/meeting-gateway
# The entry bundled with everything but what is read from disk at run time: the LiveKit client (a native binary),
# playwright-core, and the vendored library, which reads its page scripts from its own folder.
RUN bun run --cwd apps/meeting-gateway build

# The service's production dependencies, from the same lockfile. Only those three are read from here.
FROM manifests AS deps
RUN bun install --frozen-lockfile --production --filter @agora/meeting-gateway
COPY apps/run-worker/prune-dependencies.ts apps/run-worker/
RUN node apps/run-worker/prune-dependencies.ts . apps/meeting-gateway/node_modules/@livekit/* apps/meeting-gateway/node_modules/playwright-core

FROM node:24-slim@sha256:a5f4366e834695d5f363b920c104953a535d3a9864d1bdf74566a0ebe01daee5
# ADR-0144: the Meet refuses a headless browser, so Google Chrome runs with a window on a virtual display (Xvfb). Chrome
# comes from Google's repository, which keeps only its current version: it is not pinned, and each build takes the
# newest, as a desktop Chrome would. tini reaps the browser's processes; the fonts draw the meeting's page.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl gnupg xvfb tini fonts-liberation fonts-noto-color-emoji \
  && curl -fsSL https://dl.google.com/linux/linux_signing_key.pub | gpg --dearmor -o /usr/share/keyrings/google-chrome.gpg \
  && echo "deb [arch=amd64 signed-by=/usr/share/keyrings/google-chrome.gpg] http://dl.google.com/linux/chrome/deb/ stable main" \
    > /etc/apt/sources.list.d/google-chrome.list \
  && apt-get update \
  && apt-get install -y --no-install-recommends google-chrome-stable \
  && apt-get purge -y curl gnupg \
  && apt-get autoremove -y \
  && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
  DISPLAY=:99
WORKDIR /app
COPY --from=deps /repo/node_modules ./node_modules
COPY --from=deps /repo/apps/meeting-gateway/node_modules ./apps/meeting-gateway/node_modules
COPY apps/meeting-gateway/vendor ./apps/meeting-gateway/vendor
COPY --from=build /repo/apps/meeting-gateway/dist ./apps/meeting-gateway/dist
WORKDIR /app/apps/meeting-gateway
# Chrome keeps its sandbox as an ordinary user; where the container has no user namespaces, set
# MEETING_GATEWAY_CHROME_NO_SANDBOX=true (the spike #1229 had to, on the standard Docker).
USER node
ENTRYPOINT ["/usr/bin/tini", "--"]
# The display first, then the service; the telemetry entry loads before it (ADR-0033), and without
# OTEL_EXPORTER_OTLP_ENDPOINT it starts nothing.
CMD ["sh", "-c", "Xvfb :99 -screen 0 1280x720x24 -nolisten tcp & exec node --enable-source-maps --import ./dist/instrument.mjs dist/main.mjs"]
