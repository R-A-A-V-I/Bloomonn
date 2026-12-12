# ADR-0009: Key management with AWS KMS

- Status: Proposed
- Date: 2026-12-12

## Context

[Security.md](../engineering/Security.md) requires managed keys with rotation. A Hostinger VPS has no
key management service. HR documents already use S3, so an AWS account exists.

## Decision (proposed)

Use AWS KMS for envelope encryption of sensitive columns and files, with one key per region and
per-tenant data keys. Application secrets are injected at runtime and never committed.

## Open

Needs CTO approval and AWS account details before workstream 4 uses it.
