#!/usr/bin/env node
/**
 * bloomonn-identity-operator --email <email> --by <who> [--name <name>] [--role admin|billing|support]
 *                            [--disable]
 *
 * Adds, changes or disables a Bloomonn operator. Runs as the owner role (MIGRATIONS_DATABASE_URL),
 * because the service's own role cannot write this table. This is the only way to make an operator,
 * in production too. The person signs in with this email at the console and adds an authenticator app
 * before anything opens. Disabling takes effect on their next request and ends their sessions.
 */
import { parseArgs } from 'node:util';
import pg from 'pg';
import { OPERATOR_ROLES } from '@bloomonn/contracts';
import { EMAIL } from './email-address.js';

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

const { values } = parseArgs({
  options: {
    email: { type: 'string' },
    name: { type: 'string', default: '' },
    role: { type: 'string', default: 'support' },
    by: { type: 'string' },
    disable: { type: 'boolean', default: false },
  },
});
const connectionString = process.env['MIGRATIONS_DATABASE_URL'];
if (!connectionString) fail('MIGRATIONS_DATABASE_URL is not set');
const email = values.email?.trim().toLowerCase() ?? '';
if (!EMAIL.test(email)) fail('--email is not a valid address');
if (!values.by) fail('--by is required: who is making this change');
if (!(OPERATOR_ROLES as readonly string[]).includes(values.role)) {
  fail(`--role must be one of ${OPERATOR_ROLES.join(', ')}`);
}

const client = new pg.Client({ connectionString, application_name: 'bloomonn-identity-operator' });
await client.connect();
try {
  await client.query('BEGIN');
  if (!values.disable) {
    await client.query(
      `INSERT INTO auth_user ("name", "email", "emailVerified") VALUES ($1, $2, false)
       ON CONFLICT ("email") DO NOTHING`,
      [values.name.trim() || email, email],
    );
  }
  const user = await client.query<{ id: string }>(
    `SELECT "id"::text AS id FROM auth_user WHERE "email" = $1`,
    [email],
  );
  const userId = user.rows[0]?.id;
  if (!userId) throw new Error('No one with this email has an account');
  if (values.disable) {
    const changed = await client.query(
      `UPDATE platform_operators SET status = 'disabled', changed_by = $2 WHERE user_id = $1`,
      [userId, values.by],
    );
    if (changed.rowCount === 0) throw new Error('This person is not an operator');
    await client.query(`DELETE FROM auth_session WHERE "userId" = $1`, [userId]);
  } else {
    await client.query(
      `INSERT INTO platform_operators (user_id, role, changed_by) VALUES ($1, $2, $3)
       ON CONFLICT (user_id) DO UPDATE
         SET role = EXCLUDED.role, status = 'active', changed_by = EXCLUDED.changed_by`,
      [userId, values.role, values.by],
    );
  }
  await client.query('COMMIT');
  process.stdout.write(
    `${JSON.stringify({ userId, role: values.role, status: values.disable ? 'disabled' : 'active' })}\n`,
  );
} catch (error) {
  await client.query('ROLLBACK').catch(() => undefined);
  process.exitCode = 2;
  process.stderr.write(`${error instanceof Error ? error.message : 'Could not save'}\n`);
} finally {
  await client.end();
}
