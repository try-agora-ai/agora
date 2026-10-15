# syntax=docker/dockerfile:1
# Build context: the repository root.
#   docker build -f apps/web/Dockerfile -t agora-web .
# Bun installs and bundles; Node runs (ADR-0019). The version is the one in `packageManager` of package.json.
FROM oven/bun:1.4.3-alpine AS bun

# The build stage is Node with the Bun binary, not the Bun image: there `node` is Bun itself, and the tools the
# build runs (Vite, for the web) must run on Node.
FROM node:24-alpine AS build
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /repo
COPY package.json bun.lock ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/contracts/package.json packages/contracts/
COPY packages/domain/package.json packages/domain/
RUN bun install --frozen-lockfile
COPY tsconfig.base.json ./
COPY packages packages
COPY apps apps
RUN bun run --cwd apps/web build

# Static files served by nginx, which also forwards /api to the API.
FROM nginxinc/nginx-unprivileged:1.29-alpine
ENV PORT=8080
# API_ORIGIN is required at startup (for example http://api:3000); without it nginx does not start.
COPY apps/web/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
