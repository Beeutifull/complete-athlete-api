# 0005 — Zod at every boundary; JSON Schema generated from it
2026-09-10 · Accepted

## Context
Data enters from HTTP, from YAML seed files and from the mobile app. TypeScript types do not exist at runtime. The plan format (Linear document 15) needs a machine-readable schema.

## Options
- Hand-written JSON Schema plus separate TypeScript types
- io-ts, class-validator
- Zod, with JSON Schema generated from the zod schemas

## Decision
Zod schemas in `packages/domain` are the single source of truth for types, runtime validation, OpenAPI and the plan-format JSON Schema. "Parse, don't validate": boundaries parse into typed values; the interior trusts types.

## Consequences
One declaration per entity. The API, the seed validator and the app cannot disagree about a shape. Generated schema files are checked in CI to be up to date.
