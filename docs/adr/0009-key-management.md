# ADR-0009: Key management with AWS KMS

- Status: Accepted
- Date: 2026-12-12
- Deciders: Gurshobit (CTO)

## Context

[Security.md](../engineering/Security.md) requires managed keys with rotation. A Hostinger VPS has no
key management service. HR documents already use S3 Mumbai, so the platform needs an AWS account
regardless. A self-hosted key store (OpenBao on a separate Hostinger VPS) was considered: cheaper, but
with no hardware-backed root key, and we would own unsealing, backups, patching and availability.

## Decision

- Use AWS KMS for envelope encryption of sensitive columns and files. Services run on Hostinger; only
  key operations go to AWS.
- One KMS key per data region (for example `ap-south-1`), with automatic yearly rotation. Data keys
  are generated per tenant, stored only in wrapped form next to the data, and cached in memory for a
  short time only.
- Encryption context on every KMS call includes the tenant ID and the purpose, so a wrapped key from
  one tenant cannot be unwrapped for another, and CloudTrail records which tenant each use was for.
- Each service gets its own IAM principal, allowed to use only the keys of the regions it serves.
- Application secrets are injected at runtime and never committed.
- Local development uses a local key provider behind the same interface. It refuses to start when
  `NODE_ENV=production`.

## Consequences

- An AWS account, IAM principals and KMS keys are needed before staging and production. Gurshobit is
  arranging the account (2026-12-12).
- KMS calls add latency and cost per data key operation; per-tenant data key caching keeps them low.
- Adding a data region means creating its KMS key first (see [ADR-0007](0007-data-residency.md)).

## Implementation notes (2027-01-01)

- **Files** (documents service): sensitive files are stored in S3 in their data region with SSE-KMS
  under that region's key, and an encryption context of `{tenantId, purpose: "document"}`. S3
  performs the envelope encryption, so signed upload and download URLs keep working, and
  CloudTrail records the tenant for every decryption. General files go to R2, which encrypts at
  rest.
- **Fields** (sensitive database columns such as bank details or national IDs): envelope
  encryption with per-tenant data keys, built with the first module that stores such a field
  (Core HR, Phase 3).
- Needed before staging: the AWS account, one KMS key and one S3 bucket per live region, and an
  IAM user for the documents service limited to those buckets and keys.
