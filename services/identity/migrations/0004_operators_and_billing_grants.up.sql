-- Platform operators (ADR-0012) and the billing permissions of tenant owners.

-- Bloomonn staff who may use the console. Written only by the operator CLI, which runs as the owner
-- role: the service itself can read this table but never add to it, so no bug in a request handler
-- can make someone an operator.
CREATE TABLE platform_operators (
  user_id    uuid PRIMARY KEY REFERENCES auth_user ("id") ON DELETE CASCADE,
  role       text NOT NULL,
  status     text NOT NULL DEFAULT 'active',
  -- Who ran the CLI for the latest change.
  changed_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT platform_operators_role_valid CHECK (role IN ('admin', 'billing', 'support')),
  CONSTRAINT platform_operators_status_valid CHECK (status IN ('active', 'disabled')),
  CONSTRAINT platform_operators_changed_by_length CHECK (char_length(changed_by) BETWEEN 1 AND 200)
);
COMMENT ON TABLE platform_operators IS
  'platform-scope: Bloomonn staff allowed into the console, written only by the operator CLI';
CREATE TRIGGER platform_operators_touch_updated_at BEFORE UPDATE ON platform_operators
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

DO $$
DECLARE
  runtime_role text := regexp_replace(current_user, '_owner$', '_app');
BEGIN
  IF runtime_role <> current_user AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = runtime_role) THEN
    EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON platform_operators FROM %I', runtime_role);
  END IF;
END;
$$;

-- Owners of existing tenants get the new permissions; new tenants get them from SYSTEM_ROLES. RLS is
-- forced on the owner role too, so it is lifted for this one statement inside the migration's
-- transaction. The table lock this takes keeps every other session out until it is forced again.
ALTER TABLE roles NO FORCE ROW LEVEL SECURITY;
ALTER TABLE role_grants NO FORCE ROW LEVEL SECURITY;
INSERT INTO role_grants (tenant_id, role_id, permission, scope)
SELECT r.tenant_id, r.role_id, p.permission, 'tenant'
  FROM roles r CROSS JOIN (VALUES ('billing:read'), ('billing:manage')) AS p (permission)
 WHERE r.key = 'owner' AND r.system
ON CONFLICT (tenant_id, role_id, permission) DO NOTHING;
ALTER TABLE roles FORCE ROW LEVEL SECURITY;
ALTER TABLE role_grants FORCE ROW LEVEL SECURITY;
