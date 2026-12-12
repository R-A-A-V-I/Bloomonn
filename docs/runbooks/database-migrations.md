# Runbook: database migrations and row-level security

Every service owns its schema (ADR-0003) and writes plain SQL migrations (ADR-0005), run by
`bloomonn-migrate` from `@bloomonn/db`.

## Writing a migration

1. Add a pair of files in the service's `migrations/` folder, numbered one above the last:
   `0007_add_employee_grade.up.sql` and `0007_add_employee_grade.down.sql`.
2. Every tenant-owned table must have:
   - a `tenant_id uuid NOT NULL` column, first in the primary key and in every foreign key;
   - `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY`;
   - a policy comparing `tenant_id` with `nullif(current_setting('app.tenant_id', true), '')::uuid`,
     with both `USING` and `WITH CHECK`.
3. Never edit a migration that has run anywhere. The runner stores a checksum and refuses edited files.
4. Write the down file so it fully reverses the up file. Note any data the rollback cannot restore in
   the PR's "Migration and rollback" section.

Template for a tenant table:

```sql
CREATE TABLE employees (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  legal_entity_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES legal_entities (tenant_id, id)
);
ALTER TABLE employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE employees FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON employees
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
```

## Running migrations

Migrations run as the service's `_owner` role. The service itself runs as `_app`, which cannot
bypass RLS, and refuses to start otherwise (`Database.assertSafeRuntimeRole`).

```bash
export MIGRATIONS_DATABASE_URL=postgres://identity_owner:...@127.0.0.1:5432/identity
pnpm --filter @bloomonn/db exec bloomonn-migrate status --dir services/identity/migrations
pnpm --filter @bloomonn/db exec bloomonn-migrate up --dir services/identity/migrations
pnpm --filter @bloomonn/db exec bloomonn-migrate verify-rls
```

`verify-rls` fails if any table with a `tenant_id` column lacks enabled and forced RLS or a policy.
Run it after every migration in CI and before every production deploy.

## Rolling back

```bash
pnpm --filter @bloomonn/db exec bloomonn-migrate down --steps 1 --dir services/identity/migrations
```

Each migration runs in its own transaction, and an advisory lock prevents two runners at once.
