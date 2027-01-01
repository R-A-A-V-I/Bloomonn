# Proposed repository structure

```text
bloomonn/
  apps/
    web/                 # Next.js organization and employee workspace
    control-plane/       # internal admin UI
    careers/             # candidate portal
    desktop/             # Electron, wraps the web shell (ADR-0011)
    mobile/              # React Native with Expo, from Phase 3 (ADR-0011)
    api-gateway/         # NestJS
  services/
    identity/
    tenancy-billing/
    people-organization/
    workforce-time/
    payroll-finance/
    recruitment/
    talent-development/
    employee-experience/
    workplace-operations/
    documents/
    workflows-metadata/
    analytics-reporting/
    integrations/
    ai-gateway/
  packages/
    ui/
    design-tokens/
    contracts/
    authz/
    observability/
    test-utils/
  packs/
    regional/
    industry/
  infra/
    docker/
    kubernetes/
    migrations/
    monitoring/
  tests/
    e2e/
    tenant-isolation/
    performance/
  docs/
    adr/
    runbooks/
    api/
  scripts/
```

Each NestJS service uses `src/domain`, `src/application`, `src/infrastructure`, `src/interfaces`, `test`, and service-owned migrations. Next.js apps use route groups, feature folders, shared UI and typed API clients. Flutter uses feature-based modules with presentation, domain and data layers. Shared packages must not contain domain persistence or bypass service APIs. Monorepo tooling (pnpm/Turborepo or Nx) requires a decision; Flutter retains its own package tooling. Adapt to existing repository rather than blindly scaffolding.
