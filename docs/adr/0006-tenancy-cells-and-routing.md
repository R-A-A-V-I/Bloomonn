# ADR-0006: Cell-based tenancy and tenant routing

- Status: Accepted
- Date: 2026-12-12
- Deciders: Gurshobit (CTO)

## Context

Raavi Labs uses cell-based multi-tenancy over a shared deployment, with the tenant resolved by subdomain
or custom domain plus a tenant header. The Bloomonn docs call for shared tables with RLS, and dedicated
databases for regulated tenants.

## Decision

- A **cell** is a deployment of the data plane with its own databases. Each tenant belongs to exactly
  one cell, recorded in the tenant registry. Regulated or very large tenants can get a dedicated cell.
- Inside a cell, tenants share tables protected by RLS ([ADR-0005](0005-data-access-sql-and-rls.md)).
- The gateway resolves the tenant from the subdomain or a verified custom domain, accepts a
  `x-tenant-id` header for API clients, and always checks it against the caller's membership.
  Client-supplied tenant IDs are never trusted alone.
- Phase 1 runs one cell, with the cell ID already present in the registry and in tenant context.

## Consequences

- Moving a tenant between cells is a planned, audited operation (designed in Phase 2).
- A noisy tenant affects only its cell; per-tenant rate limits limit the blast radius inside a cell.
