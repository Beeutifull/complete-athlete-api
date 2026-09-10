# 0006 — REST with OpenAPI, generated client for the app
2026-09-10 · Accepted

## Context
The first client is a TypeScript mobile app. Later clients may include a web app for coaches and third-party tools.

## Options
- tRPC (end-to-end types, TypeScript-only clients)
- GraphQL
- REST with OpenAPI

## Decision
REST endpoints described by OpenAPI generated from zod route schemas. A TypeScript client is generated for the app.

## Consequences
Any client can integrate; documentation lives at `/docs`. We give up tRPC's zero-ceremony typing, but keep typed clients through generation.
