#!/usr/bin/env bash
# Smoke-tests the local stack in infra/docker. Used by developers and by CI.
# Exits non-zero on the first failed check.
set -euo pipefail

cd "$(dirname "$0")/../infra/docker"
# shellcheck disable=SC1091
set -a && . ./.env && set +a
dc() { docker compose "$@"; }
pass() { printf '  ok   %s\n' "$1"; }
fail() { printf "  FAIL %s\n" "$1" >&2; exit 1; }

echo "PostgreSQL"
for svc in $(echo "$SERVICE_DATABASES" | tr ',' ' '); do
  dc exec -T -e PGPASSWORD="$SERVICE_ROLE_PASSWORD" postgres \
    psql -h localhost -U "${svc}_app" -d "$svc" -tAc 'SELECT 1' | grep -qx 1
  pass "$svc: app role connects"
done

# RLS proof: the runtime role cannot see rows from another tenant, and sees nothing without a tenant set.
dc exec -T -e PGPASSWORD="$SERVICE_ROLE_PASSWORD" postgres psql -v ON_ERROR_STOP=1 -q -h localhost -U tenancy_owner -d tenancy <<'SQL' >/dev/null
DROP TABLE IF EXISTS _rls_smoke;
CREATE TABLE _rls_smoke (tenant_id uuid NOT NULL, note text NOT NULL);
ALTER TABLE _rls_smoke ENABLE ROW LEVEL SECURITY;
ALTER TABLE _rls_smoke FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON _rls_smoke
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
SQL
rls() {
  dc exec -T -e PGPASSWORD="$SERVICE_ROLE_PASSWORD" postgres psql -v ON_ERROR_STOP=1 -tAq -h localhost -U tenancy_app -d tenancy -c "$1"
}
A=11111111-1111-1111-1111-111111111111
B=22222222-2222-2222-2222-222222222222
rls "BEGIN; SELECT set_config('app.tenant_id','$A',true); INSERT INTO _rls_smoke VALUES ('$A','a'); COMMIT;" >/dev/null
rls "BEGIN; SELECT set_config('app.tenant_id','$B',true); INSERT INTO _rls_smoke VALUES ('$B','b'); COMMIT;" >/dev/null
[ "$(rls "BEGIN; SELECT set_config('app.tenant_id','$A',true); SELECT count(*) FROM _rls_smoke; COMMIT;" | grep -E '^[0-9]+$')" = 1 ] && pass "RLS: tenant A sees only its own row" || fail "RLS: tenant A sees only its own row"
[ "$(rls 'SELECT count(*) FROM _rls_smoke' | grep -E '^[0-9]+$')" = 0 ] && pass "RLS: no tenant set returns no rows" || fail "RLS: no tenant set returns no rows"
if rls "BEGIN; SELECT set_config('app.tenant_id','$A',true); INSERT INTO _rls_smoke VALUES ('$B','x'); COMMIT;" >/dev/null 2>&1; then
  echo "  FAIL RLS: cross-tenant insert was allowed" >&2; exit 1
fi
pass "RLS: cross-tenant insert rejected"
dc exec -T -e PGPASSWORD="$SERVICE_ROLE_PASSWORD" postgres psql -q -h localhost -U tenancy_owner -d tenancy -c 'DROP TABLE _rls_smoke' >/dev/null

echo "Valkey"
dc exec -T valkey valkey-cli -a "$VALKEY_PASSWORD" --no-auth-warning ping | grep -qx PONG && pass "authenticated ping" || fail "authenticated ping"
if dc exec -T valkey sh -c 'unset VALKEYCLI_AUTH; valkey-cli ping' 2>/dev/null | grep -qx PONG; then
  echo "  FAIL Valkey accepts unauthenticated clients" >&2; exit 1
fi
pass "unauthenticated access refused"

echo "Kafka"
topic="smoke.check.$(date +%s)"
dc exec -T kafka /opt/kafka/bin/kafka-topics.sh --bootstrap-server localhost:9092 --create --topic "$topic" --partitions 1 --replication-factor 1 >/dev/null
echo hello | dc exec -T kafka /opt/kafka/bin/kafka-console-producer.sh --bootstrap-server localhost:9092 --topic "$topic" >/dev/null
dc exec -T kafka /opt/kafka/bin/kafka-console-consumer.sh --bootstrap-server localhost:9092 --topic "$topic" --from-beginning --max-messages 1 --timeout-ms 20000 2>/dev/null | grep -qx hello
pass "produce and consume"
dc exec -T kafka /opt/kafka/bin/kafka-topics.sh --bootstrap-server localhost:9092 --delete --topic "$topic" >/dev/null

echo "Object storage"
for bucket in $(echo "$OBJECT_STORAGE_BUCKETS" | tr ',' ' '); do
  docker run --rm --network bloomonn_default \
    -e AWS_ACCESS_KEY_ID="$OBJECT_STORAGE_ACCESS_KEY" -e AWS_SECRET_ACCESS_KEY="$OBJECT_STORAGE_SECRET_KEY" \
    -e AWS_DEFAULT_REGION=us-east-1 amazon/aws-cli:2.43.7 \
    --endpoint-url http://object-storage:9000 s3api head-bucket --bucket "$bucket" >/dev/null
  pass "bucket $bucket exists"
done

echo "Mail, telemetry and dashboards"
curl -fsS http://127.0.0.1:8025/readyz >/dev/null && pass "Mailpit ready" || fail "Mailpit ready"
curl -fsS -X POST http://127.0.0.1:4318/v1/metrics -H 'Content-Type: application/json' -d '{}' >/dev/null && pass "OTel collector accepts OTLP" || fail "OTel collector accepts OTLP"
for _ in $(seq 1 12); do
  curl -fsS 'http://127.0.0.1:9090/api/v1/query?query=up%7Bjob%3D%22otel-collector%22%7D' | grep -q '"value":\[[^]]*,"1"\]' && break
  sleep 5
done
curl -fsS 'http://127.0.0.1:9090/api/v1/query?query=up%7Bjob%3D%22otel-collector%22%7D' | grep -q '"value":\[[^]]*,"1"\]' && pass "Prometheus scrapes the collector" || fail "Prometheus scrapes the collector"
curl -fsS http://127.0.0.1:3001/api/health | grep -q '"database": *"ok"' && pass "Grafana healthy" || fail "Grafana healthy"

echo "All local environment checks passed."
