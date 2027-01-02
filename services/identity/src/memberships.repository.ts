import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Grant } from '@bloomonn/authz';
import { sql, type QueryExecutor } from '@bloomonn/db';
import type { SystemRole } from './permissions.js';

/**
 * Membership, role and invitation queries. Every method takes the caller's tenant transaction
 * (RLS applies), except `listUserTenants`, which reads the platform index by user ID.
 */

const roleRow = z.object({
  role_id: z.string(),
  key: z.string(),
  privileged: z.boolean(),
});
const grantRow = z.object({
  role_id: z.string(),
  permission: z.string(),
  scope: z.enum(['self', 'reports', 'tenant']),
});
const membershipRow = z.object({ status: z.enum(['active', 'suspended']) });
const userTenantRow = z.object({ tenant_id: z.string(), status: z.string() });
const idRow = z.object({ id: z.string() });
const invitationRow = z.object({
  invitation_id: z.string(),
  email: z.string(),
  status: z.enum(['pending', 'accepted', 'revoked']),
  expires_at: z.date(),
});

export interface RoleWithGrants {
  roleId: string;
  key: string;
  privileged: boolean;
  grants: Grant[];
}

export function hashToken(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest();
}

async function attachGrants(
  tx: QueryExecutor,
  roles: z.infer<typeof roleRow>[],
): Promise<RoleWithGrants[]> {
  if (roles.length === 0) return [];
  const ids = roles.map((r) => r.role_id);
  const grants = await tx.many(
    grantRow,
    sql`SELECT role_id, permission, scope FROM role_grants WHERE role_id = ANY(${ids}::uuid[])`,
  );
  return roles.map((role) => ({
    roleId: role.role_id,
    key: role.key,
    privileged: role.privileged,
    grants: grants
      .filter((g) => g.role_id === role.role_id)
      .map((g) => ({ permission: g.permission, scope: g.scope })),
  }));
}

export const memberships = {
  async findMembership(tx: QueryExecutor, userId: string) {
    return tx.maybeOne(
      membershipRow,
      sql`SELECT status FROM memberships WHERE user_id = ${userId}`,
    );
  },

  async rolesOfMember(tx: QueryExecutor, userId: string): Promise<RoleWithGrants[]> {
    const roles = await tx.many(
      roleRow,
      sql`SELECT r.role_id, r.key, r.privileged
            FROM membership_roles mr
            JOIN roles r ON r.tenant_id = mr.tenant_id AND r.role_id = mr.role_id
           WHERE mr.user_id = ${userId}
           ORDER BY r.key`,
    );
    return attachGrants(tx, roles);
  },

  async rolesByKeys(tx: QueryExecutor, keys: readonly string[]): Promise<RoleWithGrants[]> {
    if (keys.length === 0) return [];
    const roles = await tx.many(
      roleRow,
      sql`SELECT role_id, key, privileged FROM roles WHERE key = ANY(${[...keys]}::text[]) ORDER BY key`,
    );
    return attachGrants(tx, roles);
  },

  /** Platform index; call outside a tenant transaction, only with the signed-in person's own ID. */
  async listUserTenants(tx: QueryExecutor, userId: string) {
    return tx.many(
      userTenantRow,
      sql`SELECT tenant_id::text, status FROM user_tenants WHERE user_id = ${userId} ORDER BY tenant_id`,
    );
  },

  /** Creates the login for an invited person if there is none. Returns the user ID. */
  async ensureUser(tx: QueryExecutor, email: string, name: string): Promise<string> {
    await tx.execute(
      sql`INSERT INTO auth_user ("name", "email", "emailVerified")
          VALUES (${name}, ${email}, false)
          ON CONFLICT ("email") DO NOTHING`,
    );
    const row = await tx.one(
      idRow,
      sql`SELECT "id"::text AS id FROM auth_user WHERE "email" = ${email}`,
    );
    return row.id;
  },

  userEmail(tx: QueryExecutor, userId: string) {
    return tx.maybeOne(
      z.object({ email: z.string() }),
      sql`SELECT "email" AS email FROM auth_user WHERE "id" = ${userId}`,
    );
  },

  async createInvitation(
    tx: QueryExecutor,
    input: {
      email: string;
      tokenHash: Buffer;
      invitedBy: string;
      expiresAt: Date;
      roleIds: string[];
    },
  ): Promise<string> {
    // A newer invitation replaces a pending one for the same address.
    await tx.execute(
      sql`UPDATE invitations SET status = 'revoked' WHERE email = ${input.email} AND status = 'pending'`,
    );
    const row = await tx.one(
      idRow,
      sql`INSERT INTO invitations (tenant_id, email, token_hash, invited_by, expires_at)
          VALUES (nullif(current_setting('app.tenant_id', true), '')::uuid, ${input.email},
                  ${input.tokenHash}, ${input.invitedBy}, ${input.expiresAt})
          RETURNING invitation_id::text AS id`,
    );
    for (const roleId of input.roleIds) {
      await tx.execute(
        sql`INSERT INTO invitation_roles (tenant_id, invitation_id, role_id)
            VALUES (nullif(current_setting('app.tenant_id', true), '')::uuid, ${row.id}, ${roleId})`,
      );
    }
    return row.id;
  },

  /** Locks the invitation row for the rest of the transaction. */
  async findInvitationForUpdate(tx: QueryExecutor, tokenHash: Buffer) {
    return tx.maybeOne(
      invitationRow,
      sql`SELECT invitation_id::text, email, status, expires_at
            FROM invitations WHERE token_hash = ${tokenHash} FOR UPDATE`,
    );
  },

  async invitationRoleIds(tx: QueryExecutor, invitationId: string): Promise<string[]> {
    const rows = await tx.many(
      idRow,
      sql`SELECT role_id::text AS id FROM invitation_roles WHERE invitation_id = ${invitationId}`,
    );
    return rows.map((r) => r.id);
  },

  async addMember(tx: QueryExecutor, userId: string, roleIds: readonly string[]): Promise<void> {
    await tx.execute(
      sql`INSERT INTO memberships (tenant_id, user_id, status)
          VALUES (nullif(current_setting('app.tenant_id', true), '')::uuid, ${userId}, 'active')
          ON CONFLICT (tenant_id, user_id) DO NOTHING`,
    );
    for (const roleId of roleIds) {
      await tx.execute(
        sql`INSERT INTO membership_roles (tenant_id, user_id, role_id)
            VALUES (nullif(current_setting('app.tenant_id', true), '')::uuid, ${userId}, ${roleId})
            ON CONFLICT DO NOTHING`,
      );
    }
  },

  async markAccepted(tx: QueryExecutor, invitationId: string, userId: string): Promise<void> {
    await tx.execute(
      sql`UPDATE invitations SET status = 'accepted', accepted_by = ${userId}, accepted_at = now()
           WHERE invitation_id = ${invitationId}`,
    );
  },

  /** Creates the system roles for the current tenant if missing. Returns them by key. */
  async ensureSystemRoles(
    tx: QueryExecutor,
    roles: readonly SystemRole[],
  ): Promise<Map<string, string>> {
    const ids = new Map<string, string>();
    for (const role of roles) {
      await tx.execute(
        sql`INSERT INTO roles (tenant_id, key, name, privileged, system)
            VALUES (nullif(current_setting('app.tenant_id', true), '')::uuid, ${role.key}, ${role.name},
                    ${role.privileged}, true)
            ON CONFLICT (tenant_id, key) DO NOTHING`,
      );
      const row = await tx.one(
        idRow,
        sql`SELECT role_id::text AS id FROM roles WHERE key = ${role.key}`,
      );
      ids.set(role.key, row.id);
      for (const grant of role.grants) {
        await tx.execute(
          sql`INSERT INTO role_grants (tenant_id, role_id, permission, scope)
              VALUES (nullif(current_setting('app.tenant_id', true), '')::uuid, ${row.id},
                      ${grant.permission}, ${grant.scope})
              ON CONFLICT (tenant_id, role_id, permission) DO UPDATE SET scope = EXCLUDED.scope`,
        );
      }
    }
    return ids;
  },
};
