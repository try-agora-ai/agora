# syntax=docker/dockerfile:1
# Contexto de build: a raiz do repositório.
#   docker build -f apps/api/Dockerfile -t agora-api .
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
COPY apps/api apps/api
RUN pnpm --filter @agora/api build

FROM node:24-alpine
ENV NODE_ENV=production
# Na imagem as migrations ficam ao lado do bundle; `node dist/migrate.mjs` as aplica.
ENV MIGRATIONS_DIR=/app/migrations
WORKDIR /app
COPY --from=build /repo/apps/api/dist ./dist
COPY --from=build /repo/packages/domain/migrations ./migrations
USER node
EXPOSE 3000
CMD ["node", "--enable-source-maps", "dist/main.mjs"]
