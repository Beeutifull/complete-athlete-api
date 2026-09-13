# 0012 — Training history is relational; content and assessments are validated jsonb documents
2026-09-13 · Proposed (accepted when docs/design/database.md is approved)

## Context
The first logged workout makes the history tables expensive to change. Plans, the exercise library and
assessments are documents that change rarely and are always read whole.

## Options
- Everything relational (plan split into ~20 tables)
- Everything jsonb (history as documents)
- History relational with checks and indexes; documents as jsonb validated by the domain zod schemas at write time

## Decision
The third option. `workouts`, `exercise_sets`, `cardio_logs`, `pain_reports`, `body_logs` are column-per-value
tables with `CHECK` constraints and the indexes the first slice needs. `exercises`, `skill_ladders`,
`program_templates`, `assessments` store the domain object as jsonb plus a few extracted columns used for
filtering. Engine state on an assignment carries `state_version` so the engine migrates its own shape.

## Consequences
Aggregations (e1RM trend, weekly volume, Zone 2 minutes) are plain SQL. A change to the plan format is a zod
change and no data rewrite. Extracting a new filter column from jsonb later is one migration with a backfill.
