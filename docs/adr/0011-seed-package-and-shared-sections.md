# 0011 — Seed content lives in its own workspace package; shared plan sections are typed
2026-09-13 · Accepted

## Context
COM-44 turns the Fitness Plan documents into data: an exercise library, five skill ladders and one program template, all YAML. Something has to parse those files, validate them against the domain schemas and report problems in a way a plan author can act on. The same code will later feed `pnpm seed:load` (ADR 0010) and could be reused by tooling around plan authoring.

The plan format (document 15 §3.7) has `shared` sections (warmup, cooldown, mobility) so a session references one definition instead of repeating fifteen slots. The domain schema from COM-27 typed those as `Record<string, unknown>`, so nothing checked the exercise ids inside them.

## Options
- Put YAML parsing into `packages/domain`: one package fewer, but domain would gain a `yaml` dependency and file-system code it does not need on the phone
- Put it into `apps/api` as a script: hidden from tests and from any future authoring tool
- A fourth workspace package `packages/seed` depending on `domain`, with the Node file reader kept in a separate module

For shared sections: keep `unknown` and validate by hand in the validator, or give them a real schema (`SharedSection`, `SharedSlot`) and let both zod and the validator see inside.

## Decision
`packages/seed` (`@complete-athlete/seed`) owns parsing and cross-file validation: `parseSeed` (shapes), `validateSeed` (relations: ids across files, program rules from document 15 §4), `checkSeed` (both). `src/fs.ts` is the only Node-specific module. Two CLIs, `seed:validate` and `seed:load`, wrap it; CI runs the first, the second refuses to write until the database exists (COM-31).

`shared` becomes `Record<SnakeId, SharedSection>`; a section may name `refEvenWeeks` so mobility variant A/B (document 12 §6) alternates by block week. The validator checks exercise ids in shared slots, `addIf`, override replacements and gate unlocks, and refuses GATED exercises anywhere except gate unlocks.

## Consequences
A wrong id anywhere in a plan fails CI with `file:path message`. Domain stays free of I/O. The seed test suite reads the real YAML, so `pnpm test` is also a content check. Shared sections are stricter than the format draft: every shared slot needs exactly one dose, which is what the app needs to display it.
