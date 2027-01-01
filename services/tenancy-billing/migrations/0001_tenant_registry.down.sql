-- Rollback note: drops the registry and every tenant record in it. Only for an empty or local
-- registry; in any shared environment restore from backup instead.
DROP TABLE IF EXISTS tenant_domains;
DROP TABLE IF EXISTS tenants;
DROP FUNCTION IF EXISTS tenants_touch_updated_at();
