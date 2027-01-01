-- Tenant memberships, roles and invitations (ADR-0004). Every table is tenant-owned: RLS enabled and
-- forced, tenant_id first in every key. Authorization data lives here, not in Better Auth.

CREATE TABLE roles (
  tenant_id  uuid NOT NULL,
  role_id    uuid NOT NULL DEFAULT gen_random_uuid(),
  key        text NOT NULL,
  name       text NOT NULL,
  -- Privileged roles only take effect in a session with a strong second factor (src/amr.ts).
  privileged boolean NOT NULL DEFAULT false,
  -- System roles are created by bootstrap and cannot be edited or deleted by tenants.
  system     boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, role_id),
  CONSTRAINT roles_key_unique UNIQUE (tenant_id, key),
  CONSTRAINT roles_key_format CHECK (key ~ '^[a-z][a-z0-9_]{1,62}$'),
  CONSTRAINT roles_name_length CHECK (char_length(name) BETWEEN 1 AND 100)
);

CREATE TABLE role_grants (
  tenant_id  uuid NOT NULL,
  role_id    uuid NOT NULL,
  permission text NOT NULL,
  scope      text NOT NULL,
  PRIMARY KEY (tenant_id, role_id, permission),
  FOREIGN KEY (tenant_id, role_id) REFERENCES roles (tenant_id, role_id) ON DELETE CASCADE,
  CONSTRAINT role_grants_permission_format CHECK (permission ~ '^[a-z][a-z0-9_]*:[a-z][a-z0-9_]*$'),
  CONSTRAINT role_grants_scope_valid CHECK (scope IN ('self', 'reports', 'tenant'))
);

CREATE TABLE memberships (
  tenant_id  uuid NOT NULL,
  user_id    uuid NOT NULL REFERENCES auth_user ("id") ON DELETE CASCADE,
  status     text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id),
  CONSTRAINT memberships_status_valid CHECK (status IN ('active', 'suspended'))
);

CREATE TABLE membership_roles (
  tenant_id uuid NOT NULL,
  user_id   uuid NOT NULL,
  role_id   uuid NOT NULL,
  PRIMARY KEY (tenant_id, user_id, role_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES memberships (tenant_id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, role_id) REFERENCES roles (tenant_id, role_id) ON DELETE CASCADE
);
CREATE INDEX membership_roles_role_idx ON membership_roles (tenant_id, role_id);

CREATE TABLE invitations (
  tenant_id     uuid NOT NULL,
  invitation_id uuid NOT NULL DEFAULT gen_random_uuid(),
  email         text NOT NULL,
  -- SHA-256 of the token sent by email. The token itself is never stored.
  token_hash    bytea NOT NULL,
  status        text NOT NULL DEFAULT 'pending',
  invited_by    uuid NOT NULL,
  expires_at    timestamptz NOT NULL,
  accepted_by   uuid,
  accepted_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, invitation_id),
  CONSTRAINT invitations_token_hash_key UNIQUE (token_hash),
  CONSTRAINT invitations_status_valid CHECK (status IN ('pending', 'accepted', 'revoked')),
  CONSTRAINT invitations_email_lowercase CHECK (email = lower(email) AND char_length(email) <= 254),
  CONSTRAINT invitations_accepted_consistent CHECK (
    (status = 'accepted') = (accepted_by IS NOT NULL AND accepted_at IS NOT NULL)
  )
);
CREATE UNIQUE INDEX invitations_one_pending_per_email
  ON invitations (tenant_id, email) WHERE status = 'pending';

CREATE TABLE invitation_roles (
  tenant_id     uuid NOT NULL,
  invitation_id uuid NOT NULL,
  role_id       uuid NOT NULL,
  PRIMARY KEY (tenant_id, invitation_id, role_id),
  FOREIGN KEY (tenant_id, invitation_id) REFERENCES invitations (tenant_id, invitation_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, role_id) REFERENCES roles (tenant_id, role_id) ON DELETE CASCADE
);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['roles', 'role_grants', 'memberships', 'membership_roles', 'invitations', 'invitation_roles'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
         USING (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)
         WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)', t);
  END LOOP;
END;
$$;

-- Which tenants a person belongs to, for the tenant switcher. Memberships themselves are invisible
-- across tenants (RLS), so this platform index is kept in step by a trigger. It holds only IDs and
-- status, and is read only for the signed-in person's own user ID.
CREATE TABLE user_tenants (
  user_id   uuid NOT NULL REFERENCES auth_user ("id") ON DELETE CASCADE,
  tenant_id uuid NOT NULL,
  status    text NOT NULL,
  PRIMARY KEY (user_id, tenant_id)
);
COMMENT ON TABLE user_tenants IS
  'platform-scope: index of each person''s tenant IDs for the tenant switcher, maintained by trigger';

CREATE FUNCTION memberships_sync_user_tenants() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM user_tenants WHERE user_id = OLD.user_id AND tenant_id = OLD.tenant_id;
    RETURN OLD;
  END IF;
  INSERT INTO user_tenants (user_id, tenant_id, status)
  VALUES (NEW.user_id, NEW.tenant_id, NEW.status)
  ON CONFLICT (user_id, tenant_id) DO UPDATE SET status = EXCLUDED.status;
  RETURN NEW;
END;
$$;

CREATE TRIGGER memberships_sync_user_tenants
  AFTER INSERT OR UPDATE OF status OR DELETE ON memberships
  FOR EACH ROW EXECUTE FUNCTION memberships_sync_user_tenants();

CREATE FUNCTION touch_updated_at() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER roles_touch_updated_at BEFORE UPDATE ON roles
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER memberships_touch_updated_at BEFORE UPDATE ON memberships
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
