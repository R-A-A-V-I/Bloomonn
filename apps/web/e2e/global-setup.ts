import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

function envOf(dir: string): Record<string, string> {
  const file = [join(root, dir, '.env'), join(root, dir, '.env.example')].find(existsSync);
  const env: Record<string, string> = {};
  for (const line of file ? readFileSync(file, 'utf8').split('\n') : []) {
    const match = /^\s*([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (match?.[1]) env[match[1]] = (match[2] ?? '').trim();
  }
  return env;
}

/**
 * A fresh owner per run, in both demo organisations, so the tests can enrol an authenticator from
 * scratch every time, and a fresh console operator. Uses the same tools as the demo seed.
 */
export default async function globalSetup() {
  const run = randomBytes(4).toString('hex');
  const owner = `owner-${run}@e2e.example`;
  const tenancy = envOf('services/tenancy-billing');
  const identity = envOf('services/identity');
  const client = new pg.Client({ connectionString: tenancy['MIGRATIONS_DATABASE_URL'] });
  await client.connect();
  const { rows } = await client.query<{ tenant_id: string; slug: string }>(
    "SELECT tenant_id, slug FROM tenants WHERE slug IN ('acme', 'globex')",
  );
  await client.end();
  if (rows.length !== 2) throw new Error('Run `node scripts/local-stack.mjs --demo` first.');
  for (const row of rows) {
    const result = spawnSync(
      'node',
      [
        join(root, 'services/identity/dist/bootstrap-cli.js'),
        '--tenant-id',
        row.tenant_id,
        '--cell',
        identity['CELL_ID'] ?? 'cell-local-1',
        '--owner-email',
        owner,
        '--owner-name',
        'Noor Haddad',
      ],
      { env: { ...process.env, ...identity }, encoding: 'utf8' },
    );
    if (result.status !== 0) throw new Error(result.stderr);
  }
  const operator = `operator-${run}@e2e.example`;
  const added = spawnSync(
    'node',
    [
      join(root, 'services/identity/dist/operator-cli.js'),
      '--email',
      operator,
      '--name',
      'Devi Nair',
      '--role',
      'admin',
      '--by',
      'e2e',
    ],
    { env: { ...process.env, ...identity }, encoding: 'utf8' },
  );
  if (added.status !== 0) throw new Error(added.stderr);
  writeFileSync(
    join(root, 'apps/web/test-results-run.json'),
    JSON.stringify({ run, owner, operator }),
  );
}
