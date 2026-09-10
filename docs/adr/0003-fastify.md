# 0003 — Fastify as the HTTP framework
2026-09-10 · Accepted

## Context
We need a small, fast HTTP layer with first-class JSON Schema / OpenAPI support, and code that a learner can read top to bottom.

## Options
- Fastify
- NestJS (decorators, dependency injection, opinionated modules)
- Express, Hono

## Decision
Fastify with the zod type provider and `@fastify/swagger`.

## Consequences
Explicit wiring: every plugin and route is visible in code. Validation and OpenAPI come from the same zod schemas as the domain package. NestJS's structure would have hidden the mechanics we want to learn; Express lacks schema integration.
