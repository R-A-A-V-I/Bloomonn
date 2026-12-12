-- Tenant-defined custom fields (Raavi platform: object entity framework; Modules 01 and 30).
-- Values live in JSONB with every version kept. Copy into a service migration as-is.

CREATE TABLE custom_field_definitions (
  tenant_id uuid NOT NULL,
  entity_type text NOT NULL,
  field_key text NOT NULL,
  definition jsonb NOT NULL,
  version integer NOT NULL DEFAULT 1,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, entity_type, field_key)
);

CREATE TABLE custom_field_values (
  tenant_id uuid NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  field_values jsonb NOT NULL DEFAULT '{}'::jsonb,
  version integer NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text NOT NULL,
  PRIMARY KEY (tenant_id, entity_type, entity_id)
);

-- Supports filtering records by custom field values (for example field_values @> '{"shirt_size":"m"}').
CREATE INDEX custom_field_values_search_idx
  ON custom_field_values USING gin (field_values jsonb_path_ops);

CREATE TABLE custom_field_value_history (
  tenant_id uuid NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  version integer NOT NULL,
  field_values jsonb NOT NULL,
  changed_by text NOT NULL,
  correlation_id text NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, entity_type, entity_id, version)
);

ALTER TABLE custom_field_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE custom_field_definitions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON custom_field_definitions
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE custom_field_values ENABLE ROW LEVEL SECURITY;
ALTER TABLE custom_field_values FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON custom_field_values
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE custom_field_value_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE custom_field_value_history FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON custom_field_value_history
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
