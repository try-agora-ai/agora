# syntax=docker/dockerfile:1
# Build context: the repository root.
#   docker build -f apps/web/Dockerfile -t agora-web .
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
COPY apps apps
# #998: the support address the data deletion rule links to, written into the bundle by the build (vite.config.ts).
ARG SUPPORT_EMAIL=support@tryagora.ai
# #1232: the web's version each feedback carries; without APP_VERSION, the commit Railway builds.
ARG APP_VERSION
ARG RAILWAY_GIT_COMMIT_SHA
RUN bun run --cwd apps/web build
# #454: a .gz beside each text file, which nginx's gzip_static sends as is, so no request costs nginx a compression.
# The images and fonts are compressed already.
RUN find apps/web/dist -type f \( -name '*.js' -o -name '*.css' -o -name '*.svg' -o -name '*.json' -o -name '*.html' \) \
  -exec gzip -9 -k {} +

# Static files served by nginx, which also forwards /api to the API.
FROM nginxinc/nginx-unprivileged:1.31-alpine@sha256:b5047b9b76845eac124358373c6852377c52e4b05834a47647e955dd91cb8f1e
ENV PORT=8080
# API_ORIGIN (for example http://api:3000) and NGINX_RESOLVER (for example 127.0.0.11) are required at startup;
# without them nginx does not start.
# The largest file the Library takes, the API's LIBRARY_UPLOAD_MAX_BYTES: set the same value on both services.
ENV LIBRARY_UPLOAD_MAX_BYTES=52428800
COPY apps/web/security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY apps/web/api-proxy.conf /etc/nginx/snippets/api-proxy.conf
COPY --chmod=755 apps/web/library-upload-limit.envsh /docker-entrypoint.d/15-library-upload-limit.envsh
# #873: the one origin img-src takes besides this one, where a message's images are stored; none by default.
COPY --chmod=755 apps/web/attachment-image-origin.envsh /docker-entrypoint.d/16-attachment-image-origin.envsh
# #1215: the one host connect-src takes besides this one, the call's media server (LIVEKIT_URL of the API); none by default.
COPY --chmod=755 apps/web/call-media-origin.envsh /docker-entrypoint.d/17-call-media-origin.envsh
# #321: socat receives nginx's errors on a local UDP port, so they never touch the disk (entrypoint.sh). BusyBox's nc
# answers only the first sender, and every nginx worker sends from its own port.
USER root
RUN apk add --no-cache socat~1.8
USER 101
# Cuts the client's address and the request off nginx's error lines before the standard error (ADR-0014, #321).
COPY --chmod=755 apps/web/error-log-filter.sh /usr/local/bin/agora-error-log-filter.sh
# Runs the error reader beside the image's own entrypoint, and exits when either of them dies.
COPY --chmod=755 apps/web/entrypoint.sh /usr/local/bin/agora-entrypoint.sh
COPY apps/web/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/agora-entrypoint.sh"]
# A new ENTRYPOINT clears the base image's CMD.
CMD ["nginx", "-g", "daemon off;"]
