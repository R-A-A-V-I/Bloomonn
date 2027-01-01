-- Rollback note: deletes every login, session, passkey and 2FA secret. Local or empty databases
-- only; anywhere shared, restore from backup instead.
DROP TABLE IF EXISTS auth_rate_limit;
DROP TABLE IF EXISTS auth_sso_provider;
DROP TABLE IF EXISTS auth_passkey;
DROP TABLE IF EXISTS auth_two_factor;
DROP TABLE IF EXISTS auth_verification;
DROP TABLE IF EXISTS auth_account;
DROP TABLE IF EXISTS auth_session;
DROP TABLE IF EXISTS auth_user;
