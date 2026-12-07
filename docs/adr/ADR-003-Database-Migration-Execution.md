# ADR-003 — Database Migration and Seed Execution

- **Status:** Adopted for Phases 0–6
- **Date:** 7 December 2026
- **Authority:** `IMPLEMENTATION_PLAN.md` Section 5 and the existing Docker Compose deployment

## Context

The repository originally contained two parallel migration artifacts:

- a raw PostgreSQL schema file;
- a `node-pg-migrate` JavaScript migration with an identical schema.

It also contained two seed implementations:

- a SQL seed file executed through `psql`;
- a Node.js seed script requiring a direct host-to-database connection.

The Compose stack deliberately does not publish PostgreSQL to the host, so the Node.js seed could not run against the deployed development database without weakening network isolation. Maintaining both artifacts created a schema-drift risk.

## Decision

1. `db/migrations/001_initial_schema.sql` is the single authoritative initial schema.
2. `db/seeds/seed.sql` is the single authoritative synthetic seed.
3. Migrations and seeds are executed inside the PostgreSQL container through `docker compose cp` and `psql` with `ON_ERROR_STOP`.
4. Future schema changes must add a new ordered SQL migration file and update the root `db:migrate` command to apply all files in order.
5. The unused `node-pg-migrate` JavaScript migration and Node.js seed duplicate were removed.

## Consequences

- Database changes remain reviewable as explicit SQL.
- No additional runtime dependency or direct host database access is required.
- The team must keep migration files ordered and never edit an already-applied migration except to fix a defect before release.
- Rollback and persistence behavior must be verified on a dedicated database before deployment.
