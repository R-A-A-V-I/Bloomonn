-- Tenant registry (ADR-0006, ADR-0007). Platform tables: no tenant owns them, the gateway reads them
-- before a tenant is known, so they are marked platform-scope instead of using row-level security.
-- The runtime role may only read them; tenants are created by provisioning (Phase 2) or the seed CLI
-- running as the owner role.

CREATE TABLE tenants (
  tenant_id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug                text NOT NULL,
  display_name        text NOT NULL,
  status              text NOT NULL DEFAULT 'provisioning',
  cell_id             text NOT NULL,
  default_data_region text NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tenants_slug_key UNIQUE (slug),
  CONSTRAINT tenants_slug_format CHECK (slug ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$'),
  CONSTRAINT tenants_display_name_length CHECK (char_length(display_name) BETWEEN 1 AND 200),
  CONSTRAINT tenants_status_valid CHECK (status IN ('provisioning', 'active', 'suspended')),
  CONSTRAINT tenants_cell_format CHECK (cell_id ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  CONSTRAINT tenants_region_format CHECK (default_data_region ~ '^[a-z]{2}-[a-z]+-[0-9]$')
);

COMMENT ON TABLE tenants IS
  'platform-scope: tenant registry, read by the gateway to resolve a tenant before one is known';

-- Custom domains. Only verified domains resolve; verification is added with provisioning (Phase 2).
CREATE TABLE tenant_domains (
  hostname    text PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES tenants (tenant_id) ON DELETE CASCADE,
  verified_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tenant_domains_hostname_format CHECK (
    hostname = lower(hostname)
    AND char_length(hostname) <= 253
    AND hostname ~ '^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$'
  )
);

COMMENT ON TABLE tenant_domains IS
  'platform-scope: custom domains of the tenant registry, read by the gateway to resolve hosts';

CREATE INDEX tenant_domains_tenant_id_idx ON tenant_domains (tenant_id);

CREATE FUNCTION tenants_touch_updated_at() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER tenants_touch_updated_at
  BEFORE UPDATE ON tenants
  FOR EACH ROW EXECUTE FUNCTION tenants_touch_updated_at();

-- Default privileges grant the runtime role full DML; narrow it to read-only here.
DO $$
DECLARE
  runtime_role text := regexp_replace(current_user, '_owner$', '_app');
BEGIN
  IF runtime_role <> current_user AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = runtime_role) THEN
    EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON tenants, tenant_domains FROM %I', runtime_role);
    EXECUTE format('GRANT SELECT ON tenants, tenant_domains TO %I', runtime_role);
  END IF;
END;
$$;
