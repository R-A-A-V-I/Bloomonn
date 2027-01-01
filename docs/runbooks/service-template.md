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
