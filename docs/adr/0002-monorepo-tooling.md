# ADR-0002: Monorepo with pnpm and Turborepo

- Status: Accepted
- Date: 2026-12-12
- Deciders: Gurshobit (CTO)

## Context

[FolderStructure.md](../engineering/FolderStructure.md) proposes one repository holding web apps, NestJS
services, shared packages, regional packs and infrastructure, and leaves the tooling open between
pnpm with Turborepo and Nx.

## Decision

Use pnpm workspaces with Turborepo. Flutter keeps its own tooling inside `apps/mobile`.

## Alternatives considered

- **Nx**: richer generators and module-boundary rules, but heavier, more opinionated and more
  configuration to maintain. Boundary rules are enforced instead with ESLint and package exports.
- **Separate repositories per service**: stronger isolation of ownership, but shared contracts and
  atomic cross-service changes become much harder at this stage.

## Consequences

- Strict dependency isolation from pnpm; no phantom dependencies.
- Cached, dependency-aware builds, lint, typecheck and tests from Turborepo.
- Service scaffolding is done by a template kept in the repo instead of Nx generators.
