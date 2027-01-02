# Bloomonn

People grow here. Bloomonn is an enterprise-grade, AI-native, multi-tenant HRMS and People Operations
platform for global use.

## Documentation

- [Engineering docs](docs/engineering/README.md): modules, architecture, security, design system and
  delivery phases. Read these before changing code.
- [Architecture decision records](docs/adr/README.md): decisions that refine or override the docs.
- [Brand sheet](docs/brand/brand-sheet.png)

## Repository layout

pnpm workspaces with Turborepo ([ADR-0002](docs/adr/0002-monorepo-tooling.md)). Folders follow
[FolderStructure.md](docs/engineering/FolderStructure.md) and are added when the phase that fills them
starts, never as empty placeholders.

| Path        | Contents                                                                                      |
| ----------- | --------------------------------------------------------------------------------------------- |
| `apps/`     | Next.js web apps, Electron desktop and React Native phone apps (later), API gateway           |
| `services/` | NestJS microservices, talking over gRPC ([ADR-0003](docs/adr/0003-microservices-and-grpc.md)) |
| `packages/` | Shared libraries: contracts, authz, db, design tokens, UI, observability, test utilities      |
| `packs/`    | Regional and industry configuration packs                                                     |
| `infra/`    | Docker, migrations and monitoring                                                             |
| `tests/`    | End-to-end, tenant-isolation and performance suites                                           |
| `docs/`     | Engineering docs, ADRs, runbooks, security notes and API docs                                 |

## Getting started

Requirements: Node.js 22.12 or newer and pnpm 10 (`corepack enable` installs the pinned version).

```bash
pnpm install
pnpm lint
pnpm typecheck
pnpm format:check
```

Local services (PostgreSQL, Valkey, Kafka, object storage, mail capture and observability):
see [the local environment runbook](docs/runbooks/local-environment.md). To run every service and
the web apps with a two-tenant demo, `node scripts/local-stack.mjs --demo`; see
[the web app runbook](docs/runbooks/web-app.md). Tenant isolation controls and their tests:
[docs/security/tenant-isolation.md](docs/security/tenant-isolation.md). Setting up
customers and billing: [the control plane runbook](docs/runbooks/control-plane.md). Exit evidence:
[Phase 1](docs/engineering/phase-1-exit.md), [Phase 2](docs/engineering/phase-2-exit.md).

Commits follow [Conventional Commits](https://www.conventionalcommits.org/), checked by a commit hook.
