FROM node:24.18.0-bookworm-slim AS node-base
WORKDIR /app

FROM node-base AS manifests
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
RUN npm install --global pnpm@11.25.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
COPY apps/worker/package.json ./apps/worker/
COPY packages/database/package.json ./packages/database/

FROM manifests AS build
RUN pnpm install --frozen-lockfile
COPY tsconfig.base.json ./
COPY apps ./apps
RUN pnpm build

FROM manifests AS production-deps
RUN pnpm install --prod --frozen-lockfile

FROM build AS migrate
COPY packages/database ./packages/database
USER node
CMD ["pnpm", "--filter", "@ticketflow/database", "run", "db:migrate:deploy"]

FROM node-base AS backend
ENV NODE_ENV=production
COPY --from=production-deps /app/node_modules ./node_modules
COPY --from=production-deps /app/apps ./apps
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/apps/worker/dist ./apps/worker/dist
USER node
EXPOSE 3000
CMD ["node", "apps/api/dist/main.js"]

FROM nginxinc/nginx-unprivileged:1.30-alpine AS web
COPY infra/docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
