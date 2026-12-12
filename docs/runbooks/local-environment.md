# Runbook: local development environment

The local stack lives in `infra/docker/compose.yaml`. It runs every shared dependency Phase 1 needs.
Every port binds to `127.0.0.1`, so nothing is exposed to your network.

## Start

```bash
cd infra/docker
cp .env.example .env      # first time only; .env is git-ignored
docker compose up -d --wait
cd ../..
scripts/verify-local-env.sh
```

`verify-local-env.sh` is the same check CI runs. It proves PostgreSQL row-level security isolates two
tenants, Valkey refuses unauthenticated clients, Kafka produces and consumes, buckets exist, and telemetry
flows from the collector into Prometheus.

## Services

| Service                 | Address                                           | Purpose                                                               |
| ----------------------- | ------------------------------------------------- | --------------------------------------------------------------------- |
| PostgreSQL 18           | `localhost:5432`                                  | One database per service: `identity`, `tenancy`, `documents`, `audit` |
| Valkey 9                | `localhost:6379`                                  | Cache, password required                                              |
| Kafka 4 (KRaft)         | `localhost:9092`                                  | Events. Auto-create is off: topics are created explicitly             |
| Object storage (RustFS) | `localhost:9000`, console `localhost:9001`        | S3-compatible stand-in for Cloudflare R2 and AWS S3                   |
| Mailpit                 | SMTP `localhost:1025`, UI `localhost:8025`        | Captures all email, standing in for Resend                            |
| OpenTelemetry collector | OTLP gRPC `localhost:4317`, HTTP `localhost:4318` | Receives traces, metrics and logs                                     |
| Prometheus              | `localhost:9090`                                  | Metrics from the collector                                            |
| Grafana                 | `localhost:3001`                                  | Dashboards, Prometheus pre-provisioned                                |

## Database roles

Each service database has two roles (ADR-0005):

- `<service>_owner` owns the schema and runs migrations.
- `<service>_app` is the runtime role. It owns nothing and has no `BYPASSRLS`, so row-level security
  always applies. Services must connect with this role.

Tables must use `ENABLE` and `FORCE ROW LEVEL SECURITY`, with policies that compare `tenant_id` against
`current_setting('app.tenant_id', true)`. With no tenant set, queries return no rows.

## Object storage buckets

| Bucket                       | Stands in for                                           |
| ---------------------------- | ------------------------------------------------------- |
| `local-general`              | Cloudflare R2, general files                            |
| `local-sensitive-ap-south-1` | AWS S3 Mumbai, HR, payroll and KYC documents (ADR-0007) |

MinIO no longer publishes container images, so RustFS provides the S3 API locally. Services talk plain
S3, so production uses R2 and S3 without code changes.

## Reset

```bash
cd infra/docker
docker compose down -v    # deletes all local data
```

The PostgreSQL init script runs only on an empty volume. After changing `SERVICE_DATABASES`, reset.

## Troubleshooting

- `docker compose logs <service>` shows one service's output.
- A port clash means something else on your machine uses it. Stop that process; ports are fixed so
  services and docs stay consistent.
- Traces and logs go to the collector's debug output (`docker compose logs otel-collector`) until a trace
  backend is chosen.
