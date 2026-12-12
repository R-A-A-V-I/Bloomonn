# ADR-0007: Configurable data residency

- Status: Accepted
- Date: 2026-12-12
- Deciders: Gurshobit (CTO)

## Context

Raavi Labs stores HR, payroll and KYC documents in S3 Mumbai. Bloomonn is global, and the right location
depends on the organisation: for example, an EU organisation with branches in Mumbai.

## Decision

- Each tenant has a default data region. Each legal entity or branch can override it.
- Every stored file and sensitive record is stamped with its region when written, and is never moved
  silently. A move is an explicit, audited operation.
- The `documents` service hides storage behind one interface: Cloudflare R2 for general files, S3 in the
  record's region for HR, payroll and KYC documents.
- Phase 1 ships the policy and the interface with Mumbai (S3) and R2 live. EU and US regions are added
  before the first customer that needs them.

## Consequences

- Region is part of every document's metadata and of signed URL generation.
- Database residency for whole tenants is handled by cells ([ADR-0006](0006-tenancy-cells-and-routing.md)).
