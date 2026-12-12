# ADR-0010: Standalone product, ready to become the Argon HRMS base

- Status: Accepted
- Date: 2026-12-12
- Deciders: Gurshobit (CTO)

## Context

Bloomonn is a detailed standalone product that will later become the basis for Argon HRMS.

## Decision

- Bloomonn builds and owns its identity, tenancy and billing.
- Internal contracts are product-neutral: protobuf packages, Kafka topic and event names, and the tenant
  header do not carry the Bloomonn brand. Branding lives only in apps and design tokens.

## Consequences

Argon can embed Bloomonn services, or share identity and tenancy with them, without renaming contracts.
