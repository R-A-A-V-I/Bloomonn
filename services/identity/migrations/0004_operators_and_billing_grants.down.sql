-- Removes every operator and the billing permissions. Operators must be added again with the CLI
-- after a later upgrade; no tenant data is lost.
ALTER TABLE role_grants NO FORCE ROW LEVEL SECURITY;
DELETE FROM role_grants WHERE permission IN ('billing:read', 'billing:manage');
ALTER TABLE role_grants FORCE ROW LEVEL SECURITY;
DROP TABLE platform_operators;
