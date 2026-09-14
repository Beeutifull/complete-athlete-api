# 0007 — Self-hosted auth; User separate from Athlete
2026-09-10 · Accepted

## Context
V1 has one user. The product may later serve coaches who manage several athletes.

## Options
- Supabase Auth, Clerk, Auth0
- Own implementation: email + password, JWT access + refresh

## Decision
Own auth: argon2id password hashes, short-lived JWT access tokens, rotating refresh tokens stored in the database. `users` (login identity) and `athletes` (training profile) are separate tables from day one; a user owns athletes.

## Consequences
No external dependency for a single user, and a chance to understand JWT and refresh rotation. Adding coaches later means a `coach_athletes` relation, not a redesign. Adding OAuth later replaces only the auth module.

## Update 2026-09-13
Implemented in COM-33 with `auth_identities` (several sign-in methods per user, password being the first) and hashed, rotating refresh tokens with reuse detection. Design and reasoning: docs/design/auth.md.
