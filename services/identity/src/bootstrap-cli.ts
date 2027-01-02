#!/usr/bin/env node
/**
 * bloomonn-identity-bootstrap --tenant-id <uuid> --cell <cell> --owner-email <email> [--owner-name <name>]
 *
 * Creates a tenant's system roles and its first owner, as the runtime role inside the tenant's
 * context (so RLS applies). For local development and tests; real tenants are provisioned.
 * Reads DATABASE_URL. Refused when NODE_ENV=production.
 */
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { Database } from '@bloomonn/db';
import { runWithTenantContext } from '@bloomonn/tenant-context';
import { bootstrapTenantAccess } from './bootstrap.js';

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

const { values } = parseArgs({
  options: {
    'tenant-id': { type: 'string' },
    cell: { type: 'string' },
    'owner-email': { type: 'string' },
    'owner-name': { type: 'string', default: '' },
  },
});
if (process.env['NODE_ENV'] === 'production') fail('The bootstrap tool is not for production.');
const connectionString = process.env['DATABASE_URL'];
if (!connectionString) fail('DATABASE_URL is not set');
const tenantId = values['tenant-id'];
const cell = values.cell;
const ownerEmail = values['owner-email'];
if (!tenantId || !cell || !ownerEmail) fail('--tenant-id, --cell and --owner-email are required');

const db = new Database({ connectionString, cellId: cell, applicationName: 'identity-bootstrap' });
try {
  await db.assertSafeRuntimeRole();
  const result = await runWithTenantContext(
    {
      tenantId,
      cellId: cell,
      actor: { type: 'system', id: 'identity-bootstrap' },
      correlationId: randomUUID(),
    },
    () => bootstrapTenantAccess(db, ownerEmail, values['owner-name'] ?? ''),
  );
  process.stdout.write(`${JSON.stringify({ tenantId, ownerUserId: result.userId })}\n`);
} catch (error) {
  fail(error instanceof Error ? error.message : 'Bootstrap failed');
} finally {
  await db.close();
}
