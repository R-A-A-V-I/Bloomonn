#!/usr/bin/env node
/**
 * bloomonn-tenancy-seed --slug acme --name "Acme Corp" --cell cell-local-1 [--region ap-south-1]
 *                       [--domain hr.acme.test] [--status active]
 *
 * Adds a tenant to the registry directly, for local development and tests. Real customers are set
 * up in the operator console, which also creates their owner and subscription. Runs as the owner role (MIGRATIONS_DATABASE_URL) because the runtime role is read-only
 * here. Refused when NODE_ENV=production. A --domain is stored as verified: local use only.
 */
import { parseArgs } from 'node:util';
import pg from 'pg';
import { isDataRegion } from '@bloomonn/contracts';
import { isValidSlug, normaliseHostname } from './hosts.js';

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

const { values } = parseArgs({
  options: {
    slug: { type: 'string' },
    name: { type: 'string' },
    cell: { type: 'string' },
    region: { type: 'string', default: 'ap-south-1' },
    domain: { type: 'string' },
    status: { type: 'string', default: 'active' },
  },
});

if (process.env['NODE_ENV'] === 'production') fail('The seed tool is not for production.');
const connectionString = process.env['MIGRATIONS_DATABASE_URL'];
if (!connectionString) fail('MIGRATIONS_DATABASE_URL is not set');
const { slug, name, cell, region, status } = values;
if (!slug || !isValidSlug(slug)) fail('--slug must be a DNS label and not a reserved name');
if (!name || name.length > 200) fail('--name is required (at most 200 characters)');
if (!cell || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(cell)) fail('--cell is required');
if (!isDataRegion(region)) fail(`--region ${region} is not a live data region`);
if (!['provisioning', 'active', 'suspended'].includes(status)) fail('--status is not valid');
let domain: string | undefined;
try {
  domain = values.domain ? normaliseHostname(values.domain) : undefined;
} catch {
  fail('--domain is not a valid DNS name');
}

const client = new pg.Client({ connectionString, application_name: 'bloomonn-tenancy-seed' });
await client.connect();
try {
  await client.query('BEGIN');
  const result = await client.query<{ tenant_id: string }>(
    `INSERT INTO tenants (slug, display_name, status, cell_id, default_data_region)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING tenant_id`,
    [slug, name, status, cell, region],
  );
  const tenantId = result.rows[0]?.tenant_id;
  if (domain) {
    await client.query(
      `INSERT INTO tenant_domains (hostname, tenant_id, verified_at) VALUES ($1, $2, now())`,
      [domain, tenantId],
    );
  }
  await client.query('COMMIT');
  process.stdout.write(`${JSON.stringify({ tenantId, slug, cell, region, domain })}\n`);
} catch (error) {
  await client.query('ROLLBACK').catch(() => undefined);
  const code = (error as { code?: string }).code;
  fail(code === '23505' ? 'That slug or domain is already taken.' : 'Could not add the tenant.');
} finally {
  await client.end();
}
