# Runbook: the service template and the tenancy service

Every backend service is a NestJS gRPC microservice built on `@bloomonn/service-kit` (ADR-0003).
`services/tenancy-billing` is the reference implementation: copy its layout for a new service.

## What the service kit gives every service

| Concern         | How                                                                                            |
| --------------- | ---------------------------------------------------------------------------------------------- |
| Configuration   | `defineServiceEnv` + `loadConfig`: zod-validated env; errors name the setting, never the value |
| Transport       | NestJS gRPC with mutual TLS; `GRPC_INSECURE_LOCAL=true` only outside production                |
| Tenant context  | `TenantContextInterceptor` on every handler; context-free methods are listed explicitly        |
| Errors          | `AppError` becomes a gRPC status with `x-error-code` metadata                                  |
| Health          | standard `grpc.health.v1.Health`, NOT_SERVING until `start()` finishes                         |
| Logs            | framework logs go through the redacting JSON logger                                            |
| Shutdown        | SIGTERM/SIGINT stop new calls and drain in-flight calls for up to 10 s                         |
| Database safety | services call `Database.assertSafeRuntimeRole()` before listening                              |

## Layout of a service

```
services/<name>/
  migrations/        NNNN_name.up.sql / .down.sql (see database-migrations.md)
  src/config.ts      defineServiceEnv({...service settings})
  src/app.module.ts  Nest module; providers use explicit @Inject tokens
  src/*.controller.ts  implements the ts-proto generated <Service>Controller
  src/server.ts      create<Name>Service(config, logger): startup checks + createGrpcService
  src/main.ts        loads config, starts telemetry, then imports server.ts
  test/*.integration.test.ts  starts the real service on a free port and calls it over gRPC
  .env.example
```

Use explicit `@Inject(Token)` on every constructor parameter: test builds do not emit decorator
type metadata, so implicit injection by type would work in production and fail in tests.

## Running the tenancy service locally

```bash
docker compose -f infra/docker/compose.yaml --env-file infra/docker/.env up -d postgres
cd services/tenancy-billing
cp .env.example .env        # then set the passwords from infra/docker/.env
set -a; . ./.env; set +a
pnpm build
pnpm migrate                # as tenancy_owner
pnpm seed --slug acme --name "Acme Corp" --cell cell-local-1 --domain hr.acme.localhost
pnpm start                  # listens on GRPC_BIND_ADDRESS as tenancy_app
```

The seed tool is the only way to add tenants until provisioning (Phase 2). It refuses to run when
`NODE_ENV=production`, and stores `--domain` as already verified.

## Tenant registry rules

- Tenants resolve from `<slug>.<PLATFORM_BASE_DOMAIN>` or a **verified** custom domain. Nested
  subdomains, the apex and reserved names (`www`, `api`, `auth`, ...) never resolve to a tenant.
- The registry returns tenants in every status. The gateway refuses requests for tenants that are
  not `ACTIVE`.
- `tenants` and `tenant_domains` are platform tables, marked `platform-scope:` so the RLS audit skips
  them. The runtime role can only read them.
- Data regions must be live (`DATA_REGIONS` in `@bloomonn/contracts`). A region goes live only once
  its bucket and KMS key exist (ADR-0007, ADR-0009).

## Identity service

`services/identity` runs two listeners: gRPC for other services (`GRPC_BIND_ADDRESS`) and Better
Auth's HTTP API for the gateway (`AUTH_HTTP_BIND_ADDRESS`, paths under `/v1/auth`). Both must be
private; the gateway terminates TLS and sets `X-Forwarded-Host`, `X-Forwarded-Proto` and
`X-Forwarded-For` (replacing any client-supplied values, since rate limits key on the client
address).

```bash
cd services/identity
cp .env.example .env        # set AUTH_SECRET (openssl rand -hex 32) and the passwords
set -a; . ./.env; set +a
pnpm build && pnpm migrate
pnpm bootstrap-tenant --tenant-id <id from the tenancy seed> --cell cell-local-1 \
  --owner-email owner@example.test --owner-name "Owner"
pnpm start
```

Sign-in codes arrive in Mailpit at http://127.0.0.1:8025. Production sends through Resend
(`EMAIL_TRANSPORT=resend`, `RESEND_API_KEY`); the service refuses SMTP in production.

Sign-in flow for a client: `POST /v1/auth/email-otp/send-verification-otp` `{email, type:"sign-in"}`,
then `POST /v1/auth/sign-in/email-otp` `{email, otp}`. Owners and admins then step up with
`/v1/auth/two-factor/verify-totp` or a passkey before their roles apply.

## Documents service

`services/documents` stores files for other services. File bytes never pass through gRPC:

1. `CreateUpload` checks the name, type (allow-list), extension and size, picks the store from the
   classification and the tenant's data region (read from the tenancy service), and returns a
   signed PUT URL valid for 5 minutes plus the exact headers to send.
2. The client uploads straight to storage.
3. `CompleteUpload` checks the stored size, type and leading bytes against the declaration, then
   streams the file to ClamAV. Clean files become `AVAILABLE`; anything else is deleted and
   `REJECTED`. If ClamAV is down the file stays `QUARANTINED` and the call can be retried.
4. `CreateDownloadUrl` works only for `AVAILABLE` files: a 60-second signed URL that forces a
   download.

Storage keys are `tenants/<tenant_id>/documents/<document_id>`, enforced by a database check.
Who may see a document is decided by the calling module before it calls here.

ClamAV (`clamav` in the compose file) downloads its signatures on first start, which takes a few
minutes. Production needs the AWS and R2 settings described in ADR-0009 and `.env.example`.

## Events: outbox relay and topics

A service that writes events adds them to its `outbox_events` table in the same transaction as the
change. On start it calls `startOutboxPublisher` (`@bloomonn/messaging`), which creates its topics
if missing (broker auto-creation is off), connects an idempotent producer and relays the outbox to
Kafka until shutdown. Settings: `KAFKA_BROKERS` and `KAFKA_REPLICATION_FACTOR` (1 locally, 3 in
production), from `kafkaEnvShape` in the service kit.

Every topic is listed in `EVENT_TOPICS` (`@bloomonn/contracts`). A new event type is added there in
the same change that first publishes it, so the audit service subscribes to it.

## Audit service

`services/audit` consumes every topic in `EVENT_TOPICS` (consumer group `AUDIT_CONSUMER_GROUP`)
into `audit_events`, one hash chain per tenant:

- Each entry stores the event's type, actor, correlation ID, time and redacted payload, numbered
  from 1 with no gaps. `hash = SHA-256(prev_hash || canonical JSON of the entry)`.
- The runtime role can only insert and read. A trigger refuses UPDATE, DELETE and TRUNCATE for every
  role, including the owner.
- A redelivered event is recorded once (`processed_events`). An event that cannot be parsed or
  recorded after 5 attempts goes to `<topic>.dlq.<group>`; only its topic and the reason are logged.
- `ListAuditEvents` returns the caller's tenant only, newest first, with an optional event type
  prefix or actor filter. Page tokens are signed (`PAGE_CURSOR_SECRET`) and bound to the tenant and
  filters. The gateway admits only callers with `audit:read`.
- `VerifyAuditChain` recomputes the tenant's chain and reports the first entry that was changed or
  removed. Run it for every tenant after any restore, and as part of the access review.

Payloads carry IDs rather than personal data, so an erasure request is handled in the owning
service and the audit chain stays intact.

## API gateway

`services/api-gateway` (NestJS on Fastify) is the only public entry point. The REST contract is
`packages/contracts/openapi/gateway.v1.json`; a unit test keeps it in step with the routes.

Every request, in order:

1. **Edge** (before routing): a correlation ID (the client's if well-formed, otherwise new), security
   headers, a valid Host, a per-network rate limit (IPv4 address or IPv6 /64), a stricter one on
   `/v1/auth`, the same-origin check for state-changing requests, then the tenant. On an organisation
   address the tenant comes from the registry; `x-tenant-id` must match or be left out. On the
   platform host an API client may pick a tenant with `x-tenant-id`. Unknown hosts and tenants in
   other cells get 404; inactive organisations get 422.
2. **Guard**: a per-tenant rate limit, then the route's rule. Every route declares `@Public`,
   `@Authenticated` or `@RequirePermission`, and a route without one is refused. For the last two
   the session cookie goes to identity `ResolvePrincipal`, which checks membership and drops
   privileged roles until the session has a second factor.
3. **Handler** runs in the tenant context, with the person as actor, so every upstream gRPC call
   carries it.

`/v1/auth/*` streams to identity's Better Auth API. The gateway removes any forwarding headers the
client sent and sets `X-Forwarded-For/Host/Proto` itself from what it verified. `TRUSTED_PROXIES`
must list the load balancer and the Cloudflare ranges in production, or client IPs (and therefore
rate limits) are wrong. Only SAML callbacks skip the same-origin check; they are signed by the
identity provider.

Rate-limit counters live in Valkey (`rl:<cell>:<bucket>:<subject>:<window>`). If Valkey is
unreachable each instance falls back to local counters and logs a warning once a minute.
