-- Control plane (Phase 2, ADR-0012): provisioning, plans, subscriptions, entitlements and invoices.
--
-- Two kinds of table:
--   * platform tables (plans, provisioning, counters, staff log) that no tenant owns, marked
--     platform-scope;
--   * tenant-owned tables (billing_accounts, subscriptions, invoices, ...) with forced row-level
--     security. Their second policy, platform_read, lets the operator console and the billing clock
--     read across tenants, but only in a transaction that sets app.platform_read, and never write.

-- 1. The registry becomes writable for provisioning and suspension, and nothing else: the runtime
--    role can add a tenant and change its status, but cannot delete one or move its address or cell.
ALTER TABLE tenants ADD COLUMN status_reason text,
  ADD CONSTRAINT tenants_status_reason_length CHECK (char_length(status_reason) <= 500);

CREATE INDEX tenants_created_idx ON tenants (created_at DESC, tenant_id DESC);

-- 2. Plans
CREATE TABLE plans (
  plan_key    text PRIMARY KEY,
  name        text NOT NULL,
  description text NOT NULL DEFAULT '',
  status      text NOT NULL DEFAULT 'draft',
  min_seats   integer NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plans_key_format CHECK (plan_key ~ '^[a-z][a-z0-9_]{1,62}$'),
  CONSTRAINT plans_name_length CHECK (char_length(name) BETWEEN 1 AND 100),
  CONSTRAINT plans_description_length CHECK (char_length(description) <= 500),
  CONSTRAINT plans_status_valid CHECK (status IN ('draft', 'active', 'retired')),
  CONSTRAINT plans_min_seats_range CHECK (min_seats BETWEEN 1 AND 1000000)
);

CREATE TABLE plan_prices (
  plan_key          text NOT NULL REFERENCES plans (plan_key) ON DELETE CASCADE,
  currency          text NOT NULL,
  billing_interval  text NOT NULL,
  unit_amount_minor bigint NOT NULL,
  PRIMARY KEY (plan_key, currency, billing_interval),
  CONSTRAINT plan_prices_currency_format CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT plan_prices_interval_valid CHECK (billing_interval IN ('month', 'year')),
  CONSTRAINT plan_prices_amount_range CHECK (unit_amount_minor BETWEEN 0 AND 100000000000)
);

CREATE TABLE plan_entitlements (
  plan_key        text NOT NULL REFERENCES plans (plan_key) ON DELETE CASCADE,
  entitlement_key text NOT NULL,
  PRIMARY KEY (plan_key, entitlement_key),
  CONSTRAINT plan_entitlements_key_format CHECK (entitlement_key ~ '^[a-z]+\.[a-z][a-z0-9_]*$')
);

-- 3. Provisioning
CREATE TABLE provisioning_jobs (
  tenant_id       uuid PRIMARY KEY REFERENCES tenants (tenant_id) ON DELETE CASCADE,
  idempotency_key text NOT NULL,
  -- The whole validated request, so a retry never needs the operator to type it again.
  request         jsonb NOT NULL,
  requested_by    text NOT NULL,
  correlation_id  text NOT NULL,
  status          text NOT NULL DEFAULT 'running',
  completed_steps jsonb NOT NULL DEFAULT '{}',
  -- Failures since the last completed step or manual retry.
  attempts        integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  -- Set while a worker runs the job; an expired lease means the worker died and another may take it.
  leased_until    timestamptz,
  last_error      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  completed_at    timestamptz,
  CONSTRAINT provisioning_jobs_idempotency_key_key UNIQUE (idempotency_key),
  CONSTRAINT provisioning_jobs_status_valid CHECK (status IN ('running', 'succeeded', 'failed'))
);
COMMENT ON TABLE provisioning_jobs IS
  'platform-scope: provisioning state of each tenant, worked through by the control plane';
CREATE INDEX provisioning_jobs_due_idx ON provisioning_jobs (next_attempt_at) WHERE status = 'running';

-- 4. Staff actions that belong to no tenant (plan changes). Append-only.
CREATE TABLE platform_audit_log (
  entry_id       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at    timestamptz NOT NULL DEFAULT now(),
  actor          text NOT NULL,
  action         text NOT NULL,
  target         text NOT NULL,
  correlation_id text NOT NULL,
  details        jsonb NOT NULL
);

-- 5. Invoice numbers: one gapless sequence per series, taken under a row lock.
CREATE TABLE invoice_counters (
  series      text PRIMARY KEY,
  last_number bigint NOT NULL
);

-- 6. Tenant-owned billing data
CREATE TABLE billing_accounts (
  tenant_id     uuid PRIMARY KEY REFERENCES tenants (tenant_id) ON DELETE CASCADE,
  legal_name    text NOT NULL,
  billing_email text NOT NULL,
  address_line1 text NOT NULL DEFAULT '',
  address_line2 text NOT NULL DEFAULT '',
  city          text NOT NULL DEFAULT '',
  region        text NOT NULL DEFAULT '',
  postal_code   text NOT NULL DEFAULT '',
  country       text NOT NULL,
  tax_id        text NOT NULL DEFAULT '',
  -- Set by billing staff only. Basis points: 1800 is 18.00%.
  tax_label     text NOT NULL DEFAULT '',
  tax_rate_bp   integer NOT NULL DEFAULT 0,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_accounts_country_format CHECK (country ~ '^[A-Z]{2}$'),
  CONSTRAINT billing_accounts_tax_rate_range CHECK (tax_rate_bp BETWEEN 0 AND 5000),
  CONSTRAINT billing_accounts_tax_labelled CHECK (tax_rate_bp = 0 OR tax_label <> '')
);

CREATE TABLE subscriptions (
  tenant_id            uuid PRIMARY KEY REFERENCES tenants (tenant_id) ON DELETE CASCADE,
  plan_key             text NOT NULL REFERENCES plans (plan_key),
  currency             text NOT NULL,
  billing_interval     text NOT NULL,
  seats                integer NOT NULL,
  unit_amount_minor    bigint NOT NULL,
  status               text NOT NULL,
  trial_ends_at        timestamptz,
  -- Periods are counted from the anchor, so a 31 January start renews on 28 February and 31 March.
  anchor_at            timestamptz,
  period_index         integer NOT NULL DEFAULT 0,
  current_period_start timestamptz NOT NULL,
  current_period_end   timestamptz NOT NULL,
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  pending_change       jsonb,
  -- When the billing clock must look at this row next; null once canceled.
  next_action_at       timestamptz,
  version              integer NOT NULL DEFAULT 1,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT subscriptions_currency_format CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT subscriptions_interval_valid CHECK (billing_interval IN ('month', 'year')),
  CONSTRAINT subscriptions_seats_range CHECK (seats BETWEEN 1 AND 1000000),
  CONSTRAINT subscriptions_amount_range CHECK (unit_amount_minor >= 0),
  CONSTRAINT subscriptions_status_valid CHECK (status IN ('trialing', 'active', 'past_due', 'canceled')),
  CONSTRAINT subscriptions_period_order CHECK (current_period_end > current_period_start),
  CONSTRAINT subscriptions_clock_consistent CHECK ((status = 'canceled') = (next_action_at IS NULL))
);
CREATE INDEX subscriptions_due_idx ON subscriptions (next_action_at) WHERE next_action_at IS NOT NULL;

CREATE TABLE entitlement_overrides (
  tenant_id       uuid NOT NULL REFERENCES tenants (tenant_id) ON DELETE CASCADE,
  entitlement_key text NOT NULL,
  enabled         boolean NOT NULL,
  reason          text NOT NULL,
  expires_at      timestamptz,
  created_by      text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, entitlement_key),
  CONSTRAINT entitlement_overrides_reason_length CHECK (char_length(reason) BETWEEN 3 AND 500)
);

CREATE TABLE invoices (
  tenant_id       uuid NOT NULL REFERENCES tenants (tenant_id) ON DELETE RESTRICT,
  invoice_id      uuid NOT NULL DEFAULT gen_random_uuid(),
  number          text NOT NULL,
  status          text NOT NULL DEFAULT 'open',
  currency        text NOT NULL,
  subtotal_minor  bigint NOT NULL,
  tax_label       text NOT NULL,
  tax_rate_bp     integer NOT NULL,
  tax_minor       bigint NOT NULL,
  total_minor     bigint NOT NULL,
  period_start    timestamptz NOT NULL,
  period_end      timestamptz NOT NULL,
  -- Both parties as they were at issue; later edits never change an issued invoice.
  issuer          jsonb NOT NULL,
  bill_to         jsonb NOT NULL,
  issued_at       timestamptz NOT NULL DEFAULT now(),
  due_at          timestamptz NOT NULL,
  paid_at         timestamptz,
  voided_at       timestamptz,
  void_reason     text,
  -- Email delivery, retried by the billing clock.
  emailed_at      timestamptz,
  email_attempts  integer NOT NULL DEFAULT 0,
  next_email_at   timestamptz DEFAULT now(),
  PRIMARY KEY (tenant_id, invoice_id),
  CONSTRAINT invoices_number_key UNIQUE (number),
  CONSTRAINT invoices_status_valid CHECK (status IN ('open', 'paid', 'void')),
  CONSTRAINT invoices_totals_consistent CHECK (
    subtotal_minor > 0 AND tax_minor >= 0 AND total_minor = subtotal_minor + tax_minor
  ),
  CONSTRAINT invoices_paid_consistent CHECK ((status = 'paid') = (paid_at IS NOT NULL)),
  CONSTRAINT invoices_void_consistent CHECK ((status = 'void') = (voided_at IS NOT NULL AND void_reason IS NOT NULL))
);
CREATE INDEX invoices_tenant_issued_idx ON invoices (tenant_id, issued_at DESC, invoice_id DESC);
CREATE INDEX invoices_open_due_idx ON invoices (due_at) WHERE status = 'open';
CREATE INDEX invoices_unsent_idx ON invoices (next_email_at) WHERE emailed_at IS NULL AND next_email_at IS NOT NULL;

CREATE TABLE invoice_lines (
  tenant_id    uuid NOT NULL,
  invoice_id   uuid NOT NULL,
  line_no      integer NOT NULL,
  description  text NOT NULL,
  quantity     integer NOT NULL,
  amount_minor bigint NOT NULL,
  PRIMARY KEY (tenant_id, invoice_id, line_no),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices (tenant_id, invoice_id) ON DELETE CASCADE
);

CREATE TABLE payments (
  tenant_id          uuid NOT NULL,
  payment_id         uuid NOT NULL DEFAULT gen_random_uuid(),
  invoice_id         uuid NOT NULL,
  provider           text NOT NULL,
  provider_reference text NOT NULL,
  currency           text NOT NULL,
  amount_minor       bigint NOT NULL,
  received_at        timestamptz NOT NULL,
  -- False when the invoice was no longer open; the money must be refunded by hand.
  applied            boolean NOT NULL,
  recorded_by        text NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, payment_id),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices (tenant_id, invoice_id) ON DELETE RESTRICT,
  -- The same bank transfer or provider payment can never be counted twice.
  CONSTRAINT payments_reference_key UNIQUE (provider, provider_reference),
  CONSTRAINT payments_provider_valid CHECK (provider IN ('stripe', 'manual')),
  CONSTRAINT payments_amount_positive CHECK (amount_minor > 0)
);
CREATE INDEX payments_invoice_idx ON payments (tenant_id, invoice_id);

-- Payment pages opened at a provider. One live page per invoice, so it cannot be paid twice.
CREATE TABLE invoice_checkouts (
  tenant_id   uuid NOT NULL,
  invoice_id  uuid NOT NULL,
  provider    text NOT NULL,
  session_id  text NOT NULL,
  url         text NOT NULL,
  expires_at  timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, invoice_id),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices (tenant_id, invoice_id) ON DELETE CASCADE
);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['billing_accounts', 'subscriptions', 'entitlement_overrides', 'invoices',
                           'invoice_lines', 'payments', 'invoice_checkouts'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
         USING (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)
         WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)', t);
  END LOOP;
  -- Only the tables the console list and the billing clock need.
  FOREACH t IN ARRAY ARRAY['subscriptions', 'invoices'] LOOP
    EXECUTE format(
      'CREATE POLICY platform_read ON %I FOR SELECT
         USING (current_setting(''app.platform_read'', true) = ''on'')', t);
  END LOOP;
END;
$$;

CREATE TRIGGER plans_touch_updated_at BEFORE UPDATE ON plans
  FOR EACH ROW EXECUTE FUNCTION tenants_touch_updated_at();
CREATE TRIGGER billing_accounts_touch_updated_at BEFORE UPDATE ON billing_accounts
  FOR EACH ROW EXECUTE FUNCTION tenants_touch_updated_at();
CREATE TRIGGER subscriptions_touch_updated_at BEFORE UPDATE ON subscriptions
  FOR EACH ROW EXECUTE FUNCTION tenants_touch_updated_at();

-- Narrow the default grants. Financial records are never deleted by the service, issued amounts
-- never change, and staff log entries and payments are append-only.
DO $$
DECLARE
  runtime_role text := regexp_replace(current_user, '_owner$', '_app');
BEGIN
  IF runtime_role <> current_user AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = runtime_role) THEN
    EXECUTE format('GRANT INSERT ON tenants TO %I', runtime_role);
    EXECUTE format('GRANT UPDATE (status, status_reason) ON tenants TO %I', runtime_role);
    EXECUTE format('REVOKE DELETE, TRUNCATE ON plans, provisioning_jobs, billing_accounts, subscriptions, invoice_counters FROM %I', runtime_role);
    EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON platform_audit_log, payments, invoice_lines FROM %I', runtime_role);
    EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON invoices FROM %I', runtime_role);
    EXECUTE format('GRANT UPDATE (status, paid_at, voided_at, void_reason, emailed_at, email_attempts, next_email_at) ON invoices TO %I', runtime_role);
  END IF;
END;
$$;
