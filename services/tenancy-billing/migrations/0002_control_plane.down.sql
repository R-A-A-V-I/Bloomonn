-- Rollback note: drops every plan, subscription, invoice and payment record. Safe only before the
-- first real customer is billed; after that, restore from backup or fix forward. Invoices are
-- financial records that must be kept for the period the law requires.
DROP TABLE IF EXISTS invoice_checkouts;
DROP TABLE IF EXISTS payments;
DROP TABLE IF EXISTS invoice_lines;
DROP TABLE IF EXISTS invoices;
DROP TABLE IF EXISTS entitlement_overrides;
DROP TABLE IF EXISTS subscriptions;
DROP TABLE IF EXISTS billing_accounts;
DROP TABLE IF EXISTS invoice_counters;
DROP TABLE IF EXISTS platform_audit_log;
DROP TABLE IF EXISTS provisioning_jobs;
DROP TABLE IF EXISTS plan_entitlements;
DROP TABLE IF EXISTS plan_prices;
DROP TABLE IF EXISTS plans;
DROP INDEX IF EXISTS tenants_created_idx;
ALTER TABLE tenants DROP COLUMN IF EXISTS status_reason;
DO $$
DECLARE
  runtime_role text := regexp_replace(current_user, '_owner$', '_app');
BEGIN
  IF runtime_role <> current_user AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = runtime_role) THEN
    EXECUTE format('REVOKE INSERT, UPDATE ON tenants FROM %I', runtime_role);
  END IF;
END;
$$;
