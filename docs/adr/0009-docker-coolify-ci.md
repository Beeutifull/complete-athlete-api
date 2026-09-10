# 0009 — Docker images deployed by Coolify on Hetzner; GitHub Actions as CI
2026-09-10 · Accepted

## Context
A Hetzner VPS with Coolify already exists. The goal includes learning a production deployment pipeline end to end.

## Options
- Managed PaaS (Render, Fly, Railway)
- Manual SSH deploys
- Coolify (self-hosted PaaS) fed by GitHub, with GitHub Actions for CI

## Decision
GitHub Actions runs lint, typecheck, tests, seed validation and a Docker build on every push and PR. Merges to `main` deploy to a **staging** Coolify app; git tags `v*` deploy to **production**. Two apps, two databases, one Dockerfile.

## Consequences
The whole path from commit to running container is visible and owned. Backups and monitoring are our responsibility (separate tickets). Production changes require a deliberate tag.
