-- Append-only, tamper-evident audit log (Security.md, "Audit"; Architecture.md, "Audit").
-- One hash chain per tenant: hash = SHA-256(prev_hash || canonical entry). Rows are never updated or
-- deleted by the application; the runtime role has INSERT and SELECT only, and a trigger refuses
-- UPDATE and DELETE for every role. Payloads are redacted before they are stored and carry IDs,
-- not personal data, so erasure requests are met in the owning service without breaking the chain.

CREATE TABLE audit_events (
  tenant_id      uuid NOT NULL,
  seq            bigint NOT NULL,
  event_id       uuid NOT NULL,
  event_type     text NOT NULL,
  schema_version integer NOT NULL,
  source_topic   text NOT NULL,
  occurred_at    timestamptz NOT NULL,
  recorded_at    timestamptz NOT NULL DEFAULT now(),
  actor_type     text NOT NULL,
  actor_id       text NOT NULL,
  correlation_id text NOT NULL,
  causation_id   text,
  payload        jsonb NOT NULL,
  prev_hash      bytea NOT NULL,
  hash           bytea NOT NULL,
  PRIMARY KEY (tenant_id, seq),
  CONSTRAINT audit_events_event_unique UNIQUE (tenant_id, event_id),
  CONSTRAINT audit_events_seq_positive CHECK (seq > 0),
  CONSTRAINT audit_events_actor_type_valid CHECK (actor_type IN ('user', 'service', 'system')),
  CONSTRAINT audit_events_hash_length CHECK (octet_length(hash) = 32 AND octet_length(prev_hash) = 32)
);

-- Filtered listings, newest first, within one tenant.
CREATE INDEX audit_events_type_idx ON audit_events (tenant_id, event_type text_pattern_ops, seq DESC);
CREATE INDEX audit_events_actor_idx ON audit_events (tenant_id, actor_id, seq DESC);

ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON audit_events
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

CREATE FUNCTION audit_events_refuse_change() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only' USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER audit_events_append_only BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_events_refuse_change();
CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION audit_events_refuse_change();

-- Head of each tenant's chain. Locked FOR UPDATE while appending, so entries of one tenant are
-- numbered without gaps even with several consumers; different tenants never wait on each other.
CREATE TABLE audit_chain_heads (
  tenant_id  uuid PRIMARY KEY,
  last_seq   bigint NOT NULL,
  last_hash  bytea NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT audit_chain_heads_hash_length CHECK (octet_length(last_hash) = 32)
);

ALTER TABLE audit_chain_heads ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_chain_heads FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON audit_chain_heads
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

DO $$
DECLARE
  runtime_role text := regexp_replace(current_user, '_owner$', '_app');
BEGIN
  IF runtime_role <> current_user AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = runtime_role) THEN
    EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON audit_events FROM %I', runtime_role);
    EXECUTE format('GRANT SELECT, INSERT ON audit_events TO %I', runtime_role);
    EXECUTE format('REVOKE DELETE, TRUNCATE ON audit_chain_heads FROM %I', runtime_role);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON audit_chain_heads TO %I', runtime_role);
  END IF;
END;
$$;
