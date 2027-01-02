# Architecture decision records

Every significant technical decision is recorded here before implementation, as required by
[Skills.md](../engineering/Skills.md). Use [0000-template.md](0000-template.md) for new records.

| ADR                                             | Title                                                           | Status   |
| ----------------------------------------------- | --------------------------------------------------------------- | -------- |
| [0001](0001-raavi-stack-baseline.md)            | Raavi Labs stack is the baseline                                | Accepted |
| [0002](0002-monorepo-tooling.md)                | Monorepo with pnpm and Turborepo                                | Accepted |
| [0003](0003-microservices-and-grpc.md)          | Microservices with gRPC inside, REST outside                    | Accepted |
| [0004](0004-identity-better-auth.md)            | Identity with Better Auth                                       | Accepted |
| [0005](0005-data-access-sql-and-rls.md)         | Hand-written SQL with PostgreSQL row-level security             | Accepted |
| [0006](0006-tenancy-cells-and-routing.md)       | Cell-based tenancy and tenant routing                           | Accepted |
| [0007](0007-data-residency.md)                  | Configurable data residency                                     | Accepted |
| [0008](0008-ci-and-supply-chain.md)             | CI and supply-chain security on GitHub Actions                  | Accepted |
| [0009](0009-key-management.md)                  | Key management with AWS KMS                                     | Accepted |
| [0010](0010-standalone-product-argon-ready.md)  | Standalone product, ready to become the Argon HRMS base         | Accepted |
| [0011](0011-client-apps-nextjs-and-electron.md) | Client apps with Next.js, Electron and React Native, no Flutter | Accepted |
| [0012](0012-control-plane-and-billing.md)       | Control plane, subscriptions and billing                        | Proposed |

Statuses: Proposed, Accepted, Superseded by ADR-NNNN, Deprecated.
