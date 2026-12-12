# ADR-0003: Microservices with gRPC inside, REST outside

- Status: Accepted
- Date: 2026-12-12
- Deciders: Gurshobit (CTO)

## Context

The CTO requires a microservices architecture with gRPC between services.
[Architecture.md](../engineering/Architecture.md) requires versioned REST with OpenAPI, and warns
against equating every UI module with a deployable service. The repository must also follow the
no-stubs rule in [Skills.md](../engineering/Skills.md).

## Decision

- Bloomonn is built as NestJS microservices. Each service owns its schema and migrations. No service
  reads or writes another service's database.
- Synchronous service-to-service calls use **gRPC** with protobuf contracts in `packages/contracts`.
  CI runs `buf lint` and `buf breaking` on every change.
- External clients (web, mobile, integrations, customers) use **versioned REST with OpenAPI** through the
  API gateway, which calls services over gRPC.
- Asynchronous work and integration use **Kafka** events with the documented envelope and a
  transactional outbox.
- Service-to-service traffic uses mutual TLS. Tenant ID, actor and correlation ID travel in gRPC
  metadata, and the receiving service validates them again rather than trusting the caller.
- Every call has a deadline. Only idempotent calls are retried.
- Phase 1 builds five services: `api-gateway`, `identity`, `tenancy-billing` (registry part),
  `documents` and `audit`, plus a service template. Other services are created from the template in the
  phase that fills them, never as empty placeholders.

## Alternatives considered

- **gRPC end to end, including public API**: harder for customers, browsers and webhooks to consume,
  and conflicts with the documented OpenAPI requirement.
- **REST between services**: weaker contracts and no code generation for typed clients.

## Consequences

- Protobuf contracts become the single source of truth for internal APIs.
- The gateway owns REST-to-gRPC mapping and the public OpenAPI document.
- Certificates for mTLS need issuance and rotation (runbook in workstream 7).
