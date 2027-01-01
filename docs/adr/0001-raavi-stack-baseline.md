# ADR-0001: Raavi Labs stack is the baseline

- Status: Accepted
- Date: 2026-12-12
- Deciders: Gurshobit (CTO)

## Context

The engineering docs ([Architecture.md](../engineering/Architecture.md)) propose a stack that includes
MongoDB, Temporal, OpenSearch, Kubernetes and an unnamed OIDC provider. Bloomonn is a Raavi Labs product,
and the CTO confirmed that it uses the same stack as other Raavi Labs products.

## Decision

The Raavi Labs stack is the baseline. Where the Bloomonn docs differ, the Raavi stack wins:

| Area        | Choice                                                                                                                                      |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Back end    | NestJS (TypeScript strict)                                                                                                                  |
| Web         | Next.js, React, shadcn/ui, Tailwind CSS                                                                                                     |
| Mobile      | Superseded by [ADR-0011](0011-client-apps-nextjs-and-electron.md): no Flutter; Electron for desktop apps; React Native with Expo for phones |
| Messaging   | Kafka                                                                                                                                       |
| Cache       | Valkey                                                                                                                                      |
| Database    | PostgreSQL; flexible data in JSONB with version history                                                                                     |
| Data access | Hand-written, index-friendly SQL ([ADR-0005](0005-data-access-sql-and-rls.md))                                                              |
| Identity    | Better Auth ([ADR-0004](0004-identity-better-auth.md))                                                                                      |
| Files       | Cloudflare R2 for general files; S3 for HR, payroll and KYC documents ([ADR-0007](0007-data-residency.md))                                  |
| Hosting     | Hostinger VPS behind Cloudflare to start                                                                                                    |

MongoDB is dropped: PostgreSQL JSONB covers flexible documents and keeps row-level security in one place.
Temporal, OpenSearch and Kubernetes are deferred. Each needs its own ADR in the phase that first needs it.

## Consequences

- One database technology to secure, back up and audit.
- Durable workflows and search will need a decision before Phases 3 to 10 rely on them.
- Running on a VPS first means the deployment layout (Docker Compose) must be production-grade, not only a
  developer convenience.
