# ADR-0005: Hand-written SQL with PostgreSQL row-level security

- Status: Accepted
- Date: 2026-12-12
- Deciders: Gurshobit (CTO)

## Context

Raavi Labs uses hand-written, index-friendly SQL. [Architecture.md](../engineering/Architecture.md)
requires tenant IDs on tenant-owned rows, composite tenant-aware foreign keys and row-level security
as defence in depth.

## Decision

- Services query PostgreSQL with typed, hand-written SQL through a shared `packages/db` library.
  No ORM-generated queries.
- Every tenant-scoped request or job runs in a transaction that sets `app.tenant_id` with
  `set_config(..., true)` before any query. RLS policies on every tenant table compare against it.
- Services connect as a non-owner role without `BYPASSRLS`. Migrations run as a separate owner role.
- Tenant tables carry `tenant_id` and use composite primary and foreign keys that include it.
- Migrations are plain SQL, owned per service, each with a documented rollback.

## Consequences

- Query plans are predictable and reviewable.
- A missing tenant setting fails closed: RLS returns no rows.
- The tenant-isolation suite must include tests that try to bypass the wrapper.
