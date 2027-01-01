-- Transactional outbox and consumer de-duplication tables (Architecture.md).
-- Copy into a service migration as-is. Both tables are tenant-owned and protected by RLS.

CREATE TABLE outbox_events (
  tenant_id uuid NOT NULL,
  event_id uuid NOT NULL,
  topic text NOT NULL,
  message_key text NOT NULL,
  envelope jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  published_at timestamptz,
  failed_at timestamptz,
  PRIMARY KEY (tenant_id, event_id)
);

-- The relay scans pending rows across tenants in creation order.
CREATE INDEX outbox_events_pending_idx
  ON outbox_events (next_attempt_at, created_at)
  WHERE published_at IS NULL AND failed_at IS NULL;

ALTER TABLE outbox_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbox_events FORCE ROW LEVEL SECURITY;

-- Business code writes and reads only its own tenant's rows.
CREATE POLICY tenant_isolation ON outbox_events
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- The relay works across tenants, but only on this table, and only inside a transaction that
-- explicitly sets app.outbox_relay. It can update delivery columns; it cannot insert.
CREATE POLICY outbox_relay_select ON outbox_events FOR SELECT
  USING (current_setting('app.outbox_relay', true) = 'on');
CREATE POLICY outbox_relay_update ON outbox_events FOR UPDATE
  USING (current_setting('app.outbox_relay', true) = 'on')
  WITH CHECK (current_setting('app.outbox_relay', true) = 'on');

CREATE TABLE processed_events (
  tenant_id uuid NOT NULL,
  consumer_group text NOT NULL,
  event_id uuid NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, consumer_group, event_id)
);

ALTER TABLE processed_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE processed_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON processed_events
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
