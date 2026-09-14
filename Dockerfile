# syntax=docker/dockerfile:1.7
# Multi-stage build (ADR 0009, ADR 0011, LEARN COM-41):
#   build   : full Node image, pnpm install with dev deps, tsc -b compiles every workspace project,
#             `pnpm deploy` writes a pruned copy of apps/api with production deps only
#   runtime : node:24-alpine, non-root, only dist + node_modules + package.json, HEALTHCHECK
# Same image runs locally, in CI and on Coolify.

ARG NODE_VERSION=24

# ---------------------------------------------------------------- build
FROM node:${NODE_VERSION}-alpine AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true COREPACK_ENABLE_DOWNLOAD_PROMPT=0
# pnpm version comes from package.json "packageManager", the same one CI uses
RUN corepack enable
WORKDIR /app

# 1) manifests first so the install layer is cached until a dependency changes
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY packages/domain/package.json packages/domain/
COPY packages/engine/package.json packages/engine/
COPY packages/seed/package.json packages/seed/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store pnpm install --frozen-lockfile

# 2) sources, compile, prune
COPY apps ./apps
COPY packages ./packages
COPY seed ./seed
RUN pnpm typecheck
RUN pnpm --filter @complete-athlete/api deploy --legacy --prod /out

# ---------------------------------------------------------------- runtime
FROM node:${NODE_VERSION}-alpine AS runtime
# Coolify passes SOURCE_COMMIT as a build arg; CI passes GIT_SHA explicitly. /health shows it.
ARG SOURCE_COMMIT=dev
ARG GIT_SHA=$SOURCE_COMMIT
ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0 GIT_SHA=$GIT_SHA
WORKDIR /app
COPY --from=build --chown=node:node /out/package.json ./package.json
COPY --from=build --chown=node:node /out/node_modules ./node_modules
COPY --from=build --chown=node:node /out/dist ./dist
# SQL migrations run at start (ADR 0010); seed files for `node dist/cli/seed-load.js`
COPY --from=build --chown=node:node /out/drizzle ./drizzle
COPY --from=build --chown=node:node /app/seed ./seed
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/index.js"]
