# Architecture

## Proposed stack
Next.js/TypeScript web; Electron desktop apps reusing the web shell; React Native with Expo for iOS and Android (ADR-0011); NestJS domain-driven microservices; PostgreSQL transactional data; MongoDB flexible documents where justified; Valkey cache; Kafka events; Socket.IO real-time; Cloudflare R2 object storage; OpenSearch search; Temporal durable workflows; Docker/Kubernetes; OpenTelemetry, Prometheus, Grafana; OIDC/OAuth2 and SAML federation. OpenSearch, Temporal and Kubernetes remain proposed choices requiring ADRs.

## Boundaries
Control plane owns tenants, provisioning, subscriptions, entitlements and metering. Data plane owns HR domain data. Suggested service groups: identity/access, people/org, time/leave/roster, payroll/benefits/expenses, talent, learning/performance, engagement/support, assets/workplace, documents, workflows/forms, analytics/reporting, integrations, AI gateway. Do not equate every UI module with a deployable service. Split only for ownership, isolation or scale.

```mermaid
flowchart TD
  W[Web and mobile] --> G[API gateway]
  G --> I[Identity and authorization]
  G --> D[Domain services]
  C[Control plane] --> P[Provisioning and entitlements]
  P --> D
  D --> S[Service-owned data]
  D --> K[Kafka events]
  K --> R[Reporting and integrations]
  D --> A[AI gateway and approved tools]
```

## Data and contracts
Use tenant IDs on tenant-owned records, composite tenant-aware foreign keys and PostgreSQL RLS as defense in depth; validate context on every request, job and event. Separate control-plane credentials and stores. Evaluate dedicated databases for regulated tenants. Each service owns schema/migrations; no cross-service writes. Store money in decimal or integer minor units with currency, dates in UTC plus business timezone, and effective-dated employment and payroll rules. Use signed, short-lived object URLs and tenant-scoped search/cache keys.

REST versioned OpenAPI; event envelope includes event ID, schema version, tenant ID, actor, correlation ID, timestamp and payload. Transactional outbox, idempotent consumers, retries with backoff, dead-letter queues and replay controls. Avoid PII in events when references suffice. Use sagas for cross-service operations; no distributed transaction assumptions.

## Critical flows
Provision tenant: authorize operator → reserve tenant → create data/config → seed roles → activate entitlements → verify → invite admin; retry safely and record failures.
Payroll: snapshot approved inputs → validate → deterministic calculate → reconcile → maker/checker approval → lock → export/payment integration → payslips; corrections use adjustment runs, not silent edits.
AI: authenticate → authorize retrieval → retrieve tenant evidence → model gateway → validate output → approve consequential tools → audit. Treat retrieved content as untrusted.

## Operations
CI/CD with signed artifacts, migration checks, staged rollout and rollback. Backups and restore drills, tenant-aware metrics, traces and alerts. Define SLOs, RPO/RTO, data residency, load targets and cost budgets before production; no invented capacity promises.
