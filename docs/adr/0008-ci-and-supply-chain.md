# ADR-0008: CI and supply-chain security on GitHub Actions

- Status: Accepted
- Date: 2026-12-12
- Deciders: Gurshobit (CTO)

## Decision

GitHub Actions runs lint, typecheck, unit, integration, tenant-isolation and end-to-end tests, plus
CodeQL, dependency review, secret scanning, Trivy container and IaC scanning, `buf` contract checks,
an SBOM for every image and cosign signatures. Unresolved critical findings block merge, as required by
[Security.md](../engineering/Security.md).

## Implementation notes (2026-12-12)

- The repository is private. CodeQL and GitHub dependency review need GitHub Advanced Security there,
  so scanning uses open-source tools that need no licence: Semgrep (SAST), Trivy (dependencies,
  IaC and secrets) and gitleaks (secrets across full history). CodeQL can be added if Advanced
  Security is enabled.
- Trivy blocks on critical findings and reports high ones. Semgrep blocks on error-severity rules.
- Third-party actions are pinned to commit SHAs. Dependabot updates npm packages, actions and images weekly.
- SBOM generation and cosign signing start with the first container image (workstream 4).
- `buf lint` and `buf breaking` start with the first protobuf contract (workstream 3).

## Consequences

Branch protection on `main` must require these checks once they exist (set in workstream 2).
