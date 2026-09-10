# 0002 — pnpm workspace: apps/api, packages/domain, packages/engine
2026-09-10 · Accepted

## Context
The engine and the domain types must be consumable by the mobile app, which lives in a separate repository. Copying code would drift within weeks.

## Options
- Single folder, copy the engine into the app repo
- Three repositories (api, engine, app)
- One backend repository as a pnpm workspace; publish `domain` and `engine` as packages

## Decision
pnpm workspace with `apps/api`, `packages/domain`, `packages/engine`. Packages are published to GitHub Packages on release; the app depends on them like any npm dependency. Dependency direction is enforced by package boundaries: `api → engine → domain`.

## Consequences
One install, one lint, one test run. Importing Fastify from the engine is a compile error, not a code-review catch. The app repository needs a registry token to install the packages.
