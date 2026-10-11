# syntax=docker/dockerfile:1
# Build context: the repository root.
#   docker build -f apps/web/Dockerfile -t agora-web .
FROM node:24-alpine AS build
WORKDIR /repo
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/contracts/package.json packages/contracts/
COPY packages/domain/package.json packages/domain/
RUN pnpm install --frozen-lockfile
COPY tsconfig.base.json ./
COPY packages packages
COPY apps apps
RUN pnpm --filter @agora/web build

# Static files served by nginx, which also forwards /api to the API.
FROM nginxinc/nginx-unprivileged:1.29-alpine
ENV PORT=8080
# API_ORIGIN is required at startup (for example http://api:3000); without it nginx does not start.
COPY apps/web/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
