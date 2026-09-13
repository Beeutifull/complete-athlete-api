# 0001 — TypeScript on Node 22 for the backend
2026-09-10 · Accepted

## Context
The product has two clients of the same training rules: the HTTP API and a React Native app that must work offline during a workout. The rules (progression, calibration, readiness) are the most valuable part of the system and will change often as real training data arrives.

## Options
- TypeScript on Node
- Python (FastAPI), with the rules re-implemented in TypeScript on the phone
- Go or Kotlin, same duplication problem

## Decision
TypeScript on Node 22 LTS for the API, with the domain types and the engine as packages that the mobile app installs.

## Consequences
One language, one test runner, one linter. The engine exists once and runs in both places. Python's data-science ecosystem is given up for now; a later AI layer can be a separate service.

## Update 2026-09-13
Node 24 became the Active LTS line; the repo moved from 22 to 24 (`.nvmrc`, `engines`, Dockerfile). Rule stays: production runs the current Active LTS, never a Current release.
