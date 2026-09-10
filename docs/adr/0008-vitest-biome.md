# 0008 — Vitest for tests, Biome for lint and format
2026-09-10 · Accepted

## Context
The engine is specified by worked examples with numbers in the plan documents; those examples should become tests verbatim. Tooling should be minimal.

## Options
- Jest + ESLint + Prettier
- Vitest + Biome

## Decision
Vitest (TypeScript without a Babel layer, workspace-aware) and Biome (one tool for linting and formatting).

## Consequences
Fewer configs and faster runs. Biome's rule set is younger than ESLint's; if a needed rule is missing, we add ESLint for that rule only.
