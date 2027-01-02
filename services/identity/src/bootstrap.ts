import { AppError, createEvent } from '@bloomonn/contracts';
import type { Database } from '@bloomonn/db';
import { addToOutbox } from '@bloomonn/messaging';
import { EMAIL } from './email-address.js';
import { memberships } from './memberships.repository.js';
import { SYSTEM_ROLES } from './permissions.js';

/**
 * First owner of a tenant: the system roles, the owner's login and an owner membership. Idempotent.
 * Used by provisioning and by the local bootstrap CLI. Must run in tenant context.
 */
export async function bootstrapTenantAccess(
  db: Database,
  ownerEmail: string,
  ownerName: string,
): Promise<{ userId: string }> {
  const email = ownerEmail.trim().toLowerCase();
  if (!EMAIL.test(email)) throw new AppError('INVALID_ARGUMENT', 'Owner email is not valid');
  return db.withTenantTransaction(async (tx) => {
    const roleIds = await memberships.ensureSystemRoles(tx, SYSTEM_ROLES);
    const userId = await memberships.ensureUser(tx, email, ownerName.trim() || email);
    const owner = roleIds.get('owner');
    if (!owner) throw new Error('owner role missing');
    // A repeat changes nothing, so it must not write a second audit event.
    const repeated = (await memberships.rolesOfMember(tx, userId)).some((r) => r.key === 'owner');
    if (repeated) return { userId };
    await memberships.addMember(tx, userId, [owner]);
    await addToOutbox(
      tx,
      createEvent({
        eventType: 'identity.tenant_access.bootstrapped',
        schemaVersion: 1,
        payload: { ownerUserId: userId, roleKeys: SYSTEM_ROLES.map((r) => r.key) },
      }),
    );
    return { userId };
  });
}
