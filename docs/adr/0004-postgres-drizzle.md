# 0004 — PostgreSQL with Drizzle ORM
2026-09-10 · Accepted

## Context
Training history is relational (sets, sessions, exercises) and queried for trends; plans and assessments are documents whose structure is still evolving.

## Options
- Prisma
- Drizzle
- Kysely or raw SQL

## Decision
PostgreSQL. Drizzle for schema, queries and SQL migrations. Plans and assessments stored as `jsonb`, validated with zod on write; sets and workouts stored relationally.

## Consequences
Queries look like SQL, so the database stays visible. Migrations are SQL files reviewed in PRs and applied on container start (ADR 0010). Prisma's client ergonomics are traded for transparency.
