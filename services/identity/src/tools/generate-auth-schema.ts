/**
 * Prints the SQL Better Auth expects for the configured plugins, against an empty database.
 * Used to write migrations/0001_auth.up.sql by hand-reviewing the output; not run in production.
 *   AUTH_SCHEMA_DATABASE_URL=postgres://... node dist/tools/generate-auth-schema.js
 */
import pg from 'pg';
import { getMigrations } from 'better-auth/db/migration';
import { createLogger } from '@bloomonn/observability';
import { createAuth } from '../auth.js';
import type { IdentityConfig } from '../config.js';

const url = process.env['AUTH_SCHEMA_DATABASE_URL'];
if (!url) throw new Error('AUTH_SCHEMA_DATABASE_URL is not set');
const pool = new pg.Pool({ connectionString: url });
const auth = createAuth({
  config: {
    NODE_ENV: 'development',
    PLATFORM_BASE_DOMAIN: 'bloomonn.localhost',
    AUTH_SECRET: 'schema-generation-only-not-a-secret-value',
    AUTH_SESSION_TTL_SECONDS: 3600,
  } as IdentityConfig,
  pool,
  email: { send: async () => undefined },
  logger: createLogger({ service: 'schema', level: 'fatal' }),
});
const { compileMigrations } = await getMigrations(auth.options);
process.stdout.write(`${await compileMigrations()}\n`);
await pool.end();
