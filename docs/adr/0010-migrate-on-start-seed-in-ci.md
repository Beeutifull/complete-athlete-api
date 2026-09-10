# 0010 — Migrations run on container start; seed is validated in CI and loaded by command
2026-09-10 · Accepted

## Context
Schema changes must reach every environment in the same order. Seed data (exercises, skill ladders, program templates) changes through pull requests as content, not as a deploy step.

## Options
- Run migrations manually before deploying
- Migrate on start; seed on start
- Migrate on start; validate seed in CI; load seed by explicit command

## Decision
The container runs pending migrations before the server listens; if a migration fails the process exits. Seed files are validated in CI against the domain schemas and loaded with `pnpm seed:load`, never implicitly.

## Consequences
A deploy cannot run against an outdated schema. A broken plan file is rejected before it reaches a database. Loading seed is a conscious, logged action.
