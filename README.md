# Complete Athlete — API

[![ci](https://github.com/Beeutifull/complete-athlete-api/actions/workflows/ci.yml/badge.svg)](https://github.com/Beeutifull/complete-athlete-api/actions/workflows/ci.yml)

Backend for **Complete Athlete**, a hybrid-athlete training app: strength, hypertrophy, calisthenics, Zone 2 conditioning, mobility and athleticism programmed as one plan. The app is not a gym log; it knows *why* an exercise is there, *where* the athlete is in the block, and *what comes next*.

This repository holds the HTTP API, the shared domain types, and the **training engine**: the rules that turn a plan template plus an athlete's assessment into today's session, and turn logged sets into the next prescription.

## Architecture in ten lines

```
apps/api            Fastify HTTP API (REST + OpenAPI), PostgreSQL via Drizzle; drizzle/ holds SQL migrations
packages/engine     pure functions: calibration, RPE-based and double progression, readiness, session resolution
packages/domain     zod schemas + TypeScript types shared by API, seed files and the mobile app
packages/seed       YAML seed → validated domain objects; `pnpm seed:validate` (CI) and `pnpm seed:load`
seed/               exercises, skill ladders and program templates as YAML, validated in CI
schema/             JSON Schema generated from the domain package (plan format)
docs/adr/           Architecture Decision Records: why things are the way they are
```

Dependency direction is strict: `api → engine → domain` and `api → seed → domain`. The two packages have no dependency on Node, Fastify or the database, so the same engine runs on the server and inside the React Native app for offline workouts.

A plan is **data, not code** ([ADR 0005](docs/adr/0005-zod-everywhere.md), plan format spec in Linear). Anything that depends on the athlete (loads, heart-rate zones, flags) is a parameter filled from the assessment; the template never hard-codes it.

## Getting started

Requirements: Node 24 LTS (`.nvmrc`), pnpm 10, Docker (for Postgres and integration tests).

```sh
pnpm install
pnpm lint        # biome
pnpm typecheck   # tsc -b across the workspace
pnpm test        # vitest (includes the seed files)
pnpm seed:validate   # parse seed/*.yaml, report every issue with file and path
pnpm db:up           # Postgres 18 in Docker on localhost:5433 (compose.yaml; DB_PORT to change)
cp .env.example .env
pnpm seed:load       # migrate + write exercises, ladders, program (idempotent)
pnpm --filter @complete-athlete/api dev   # http://localhost:3000/health → database: ok; /docs → OpenAPI
pnpm db:generate     # after editing apps/api/src/db/schema.ts: new SQL migration in apps/api/drizzle
```

Integration tests start a throwaway Postgres 18 with testcontainers, so `pnpm test` needs Docker running.

Same image as production: `docker build -t complete-athlete-api:local . && docker run --rm -p 3000:3000 complete-athlete-api:local`.
Deployment (Coolify, DNS, health checks) is described in [docs/deploy.md](docs/deploy.md); backup and restore in [docs/runbooks/backup-restore.md](docs/runbooks/backup-restore.md). CI runs the restore drill on every PR.

Copy `.env.example` to `.env` for local configuration. `.env` files are never committed.

## Process

- Work is tracked in Linear (team `COM`). Branch names and PR titles carry the ticket id.
- Every change goes through a pull request with green CI. `main` deploys to staging via Coolify; git tags `v*` deploy to production.
- Decisions are recorded as ADRs in `docs/adr/` in the same PR that implements them.

## Status

Domain schemas, seed content and the deploy pipeline are in place; the first API slice is next. See Linear project *Backend API* for the roadmap.

## License

All rights reserved. This code is not licensed for reuse.
