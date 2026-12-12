# ADR-0008: CI and supply-chain security on GitHub Actions

- Status: Accepted
- Date: 2026-12-12
- Deciders: Gurshobit (CTO)

## Decision

GitHub Actions runs lint, typecheck, unit, integration, tenant-isolation and end-to-end tests, plus
CodeQL, dependency review, secret scanning, Trivy container and IaC scanning, `buf` contract checks,
an SBOM for every image and cosign signatures. Unresolved critical findings block merge, as required by
[Security.md](../engineering/Security.md).

## Consequences

Branch protection on `main` must require these checks once they exist (set in workstream 2).
