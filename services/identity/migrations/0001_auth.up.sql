-- Better Auth tables (ADR-0004), generated from the configured plugins with
-- src/tools/generate-auth-schema.ts and reviewed by hand. Column names are Better Auth's own
-- (camelCase, quoted); Bloomonn's tables use snake_case.
--
-- These are platform tables: a person's login is not owned by any one tenant, and a person can
-- belong to several. They have no tenant_id. Tenant data lives in the membership tables (0002),
-- which use row-level security. TOTP secrets and backup codes are stored encrypted by Better Auth;
-- sign-in codes are stored hashed.

CREATE TABLE auth_user (
  "id"               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "name"             text NOT NULL,
  "email"            text NOT NULL,
  "emailVerified"    boolean NOT NULL,
  "image"            text,
  "twoFactorEnabled" boolean,
  "createdAt"        timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"        timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT auth_user_email_key UNIQUE ("email"),
  CONSTRAINT auth_user_email_lowercase CHECK ("email" = lower("email"))
);

CREATE TABLE auth_session (
  "id"        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "expiresAt" timestamptz NOT NULL,
  "token"     text NOT NULL,
  "createdAt" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" timestamptz NOT NULL,
  "ipAddress" text,
  "userAgent" text,
  "userId"    uuid NOT NULL REFERENCES auth_user ("id") ON DELETE CASCADE,
  -- Authentication methods used for this session (RFC 8176), space separated. See src/amr.ts.
  "amr"       text,
  CONSTRAINT auth_session_token_key UNIQUE ("token")
);
CREATE INDEX auth_session_user_id_idx ON auth_session ("userId");
CREATE INDEX auth_session_expires_at_idx ON auth_session ("expiresAt");

CREATE TABLE auth_account (
  "id"                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "accountId"             text NOT NULL,
  "providerId"            text NOT NULL,
  "userId"                uuid NOT NULL REFERENCES auth_user ("id") ON DELETE CASCADE,
  "accessToken"           text,
  "refreshToken"          text,
  "idToken"               text,
  "accessTokenExpiresAt"  timestamptz,
  "refreshTokenExpiresAt" timestamptz,
  "scope"                 text,
  "password"              text,
  "createdAt"             timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"             timestamptz NOT NULL
);
CREATE INDEX auth_account_user_id_idx ON auth_account ("userId");

CREATE TABLE auth_verification (
  "id"         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "identifier" text NOT NULL,
  "value"      text NOT NULL,
  "expiresAt"  timestamptz NOT NULL,
  "createdAt"  timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"  timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX auth_verification_identifier_idx ON auth_verification ("identifier");
CREATE INDEX auth_verification_expires_at_idx ON auth_verification ("expiresAt");

CREATE TABLE auth_two_factor (
  "id"                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "secret"                  text NOT NULL,
  "backupCodes"             text NOT NULL,
  "userId"                  uuid NOT NULL REFERENCES auth_user ("id") ON DELETE CASCADE,
  "verified"                boolean,
  "failedVerificationCount" integer,
  "lockedUntil"             timestamptz
);
CREATE INDEX auth_two_factor_secret_idx ON auth_two_factor ("secret");
CREATE INDEX auth_two_factor_user_id_idx ON auth_two_factor ("userId");

CREATE TABLE auth_passkey (
  "id"           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "name"         text,
  "publicKey"    text NOT NULL,
  "userId"       uuid NOT NULL REFERENCES auth_user ("id") ON DELETE CASCADE,
  "credentialID" text NOT NULL,
  "counter"      integer NOT NULL,
  "deviceType"   text NOT NULL,
  "backedUp"     boolean NOT NULL,
  "transports"   text,
  "createdAt"    timestamptz,
  "aaguid"       text
);
CREATE INDEX auth_passkey_user_id_idx ON auth_passkey ("userId");
CREATE INDEX auth_passkey_credential_id_idx ON auth_passkey ("credentialID");

-- Providers are registered by the platform console (Phase 2); the HTTP endpoints are disabled.
CREATE TABLE auth_sso_provider (
  "id"             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "issuer"         text NOT NULL,
  "oidcConfig"     text,
  "samlConfig"     text,
  "userId"         uuid NOT NULL REFERENCES auth_user ("id") ON DELETE CASCADE,
  "providerId"     text NOT NULL,
  "organizationId" text,
  "domain"         text NOT NULL,
  CONSTRAINT auth_sso_provider_provider_id_key UNIQUE ("providerId")
);

CREATE TABLE auth_rate_limit (
  "id"          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "key"         text NOT NULL,
  "count"       integer NOT NULL,
  "lastRequest" bigint NOT NULL,
  CONSTRAINT auth_rate_limit_key_key UNIQUE ("key")
);
