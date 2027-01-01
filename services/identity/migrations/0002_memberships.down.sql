-- Rollback note: deletes all memberships, roles and invitations for every tenant. Local or empty
-- databases only; anywhere shared, restore from backup instead.
DROP TABLE IF EXISTS user_tenants;
DROP TABLE IF EXISTS invitation_roles;
DROP TABLE IF EXISTS invitations;
DROP TABLE IF EXISTS membership_roles;
DROP TABLE IF EXISTS memberships;
DROP TABLE IF EXISTS role_grants;
DROP TABLE IF EXISTS roles;
DROP FUNCTION IF EXISTS memberships_sync_user_tenants();
DROP FUNCTION IF EXISTS touch_updated_at();
