# Phase 1 exit gate: evidence

Plan-Phases.md: "Exit gate: isolation tests, CI and local environment; definition of done in
Skills.md. Evidence: reviewed PRs, test results, migration/rollback notes, demo and operational
runbook."

| Gate item | Evidence |
| --- | --- |
| Isolation tests | `tests/isolation` and the matrix in [tenant-isolation.md](../security/tenant-isolation.md), run in CI |
| CI | `.github/workflows/ci.yml` (lint, types, format, unit, protobuf breaking changes, integration, browser, local stack) and `security.yml` (gitleaks, Semgrep, Trivy); merge needs all green |
| Local environment | `infra/docker/compose.yaml`, [local-environment runbook](../runbooks/local-environment.md), `node scripts/local-stack.mjs --demo` |
| Accessibility | WCAG 2.2 AA: axe in `packages/ui` tests and on every screen in `apps/web/e2e`; contrast tests in `packages/design-tokens` |
| Migrations with rollback | Every migration has a `.down.sql`; [database-migrations runbook](../runbooks/database-migrations.md) |
| Audit on every write | Writes emit outbox events recorded by the audit service ([events runbook](../runbooks/events-and-outbox.md)) |
| Demo | Two organisations (Acme Manufacturing, Globex Europe): [web-app runbook](../runbooks/web-app.md) |
| Decisions | ADR-0001 to ADR-0011 |

Open before production (not code): AWS account with a KMS key and an S3 bucket in Mumbai, an R2
bucket, a Resend API key with a verified sending domain, and production secret storage for
`AUTH_SECRET` and `PAGE_CURSOR_SECRET`. The typeface (Figtree) is provisional until confirmed.
