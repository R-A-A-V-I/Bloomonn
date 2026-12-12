#!/bin/sh
# Creates one database per service with two roles (ADR-0005):
#   <svc>_owner  owns the schema and runs migrations
#   <svc>_app    runtime role: no ownership, no BYPASSRLS, so row-level security always applies
# Runs once, on first start of an empty data volume.
set -eu

for svc in $(echo "$SERVICE_DATABASES" | tr ',' ' '); do
  case "$svc" in
    *[!a-z0-9_]*) echo "invalid service database name: $svc" >&2; exit 1 ;;
  esac

  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
    -v svc="$svc" -v pw="$SERVICE_ROLE_PASSWORD" <<'SQL'
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS', :'svc' || '_owner', :'pw')
\gexec
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS', :'svc' || '_app', :'pw')
\gexec
SELECT format('CREATE DATABASE %I OWNER %I', :'svc', :'svc' || '_owner')
\gexec
SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC', :'svc')
\gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO %I', :'svc', :'svc' || '_app')
\gexec
SQL

  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$svc" \
    -v svc="$svc" <<'SQL'
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
SELECT format('ALTER SCHEMA public OWNER TO %I', :'svc' || '_owner')
\gexec
SELECT format('GRANT USAGE ON SCHEMA public TO %I', :'svc' || '_app')
\gexec
SELECT format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I', :'svc' || '_owner', :'svc' || '_app')
\gexec
SELECT format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO %I', :'svc' || '_owner', :'svc' || '_app')
\gexec
SQL

  echo "service database ready: $svc"
done
