#!/usr/bin/env node
/**
 * One command for the whole Phase 1 stack on a developer machine:
 *
 *   docker compose -f infra/docker/compose.yaml --env-file infra/docker/.env up -d
 *   pnpm build
 *   node scripts/local-stack.mjs [--demo]
 *
 * Runs every service's migrations, optionally seeds the two-tenant demo, then starts tenancy,
 * identity, audit, the gateway and the web app, and stops them all on Ctrl+C. Each service reads its
 * own .env (or .env.example). Secrets that must not be committed (AUTH_SECRET, PAGE_CURSOR_SECRET)
 * are generated once into .local/secrets.json, which git ignores. Refused when NODE_ENV=production.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const demo = process.argv.includes('--demo');
if (process.env.NODE_ENV === 'production') {
  console.error('local-stack is for development only.');
  process.exit(2);
}

function readEnvFile(dir) {
  const file = [join(dir, '.env'), join(dir, '.env.example')].find(existsSync);
  const env = {};
  if (!file) return env;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const match = /^\s*([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (match) env[match[1]] = match[2].trim();
  }
  return env;
}

const secretsFile = join(root, '.local', 'secrets.json');
function localSecrets() {
  if (existsSync(secretsFile)) return JSON.parse(readFileSync(secretsFile, 'utf8'));
  mkdirSync(dirname(secretsFile), { recursive: true });
  const secrets = {
    AUTH_SECRET: randomBytes(48).toString('base64'),
    PAGE_CURSOR_SECRET: randomBytes(48).toString('base64'),
  };
  writeFileSync(secretsFile, `${JSON.stringify(secrets, null, 2)}\n`, { mode: 0o600 });
  return secrets;
}
const secrets = localSecrets();

const services = [
  { name: 'tenancy', dir: 'services/tenancy-billing' },
  { name: 'identity', dir: 'services/identity', extra: { AUTH_SECRET: secrets.AUTH_SECRET } },
  {
    name: 'audit',
    dir: 'services/audit',
    extra: { PAGE_CURSOR_SECRET: secrets.PAGE_CURSOR_SECRET },
  },
  { name: 'gateway', dir: 'apps/api-gateway' },
].map((service) => ({
  ...service,
  env: { ...process.env, ...readEnvFile(join(root, service.dir)), ...service.extra },
}));
const byName = Object.fromEntries(services.map((s) => [s.name, s]));

function run(command, args, env, cwd = root) {
  const result = spawnSync(command, args, { cwd, env, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed:\n${result.stderr || result.stdout}`);
  }
  return result.stdout;
}

for (const name of ['tenancy', 'identity', 'audit']) {
  const service = byName[name];
  process.stdout.write(`migrating ${name}... `);
  run(
    'node',
    [join(root, 'packages/db/dist/cli.js'), 'up', '--dir', join(root, service.dir, 'migrations')],
    service.env,
  );
  process.stdout.write('done\n');
}

/** Two organisations, each with its own owner, plus one person who belongs to both. */
const DEMO = [
  {
    slug: 'acme',
    name: 'Acme Manufacturing',
    owners: [
      { email: 'asha@acme.example', name: 'Asha Rao' },
      { email: 'mira@consulting.example', name: 'Mira Shah' },
    ],
  },
  {
    slug: 'globex',
    name: 'Globex Europe',
    owners: [
      { email: 'lukas@globex.example', name: 'Lukas Brandt' },
      { email: 'mira@consulting.example', name: 'Mira Shah' },
    ],
  },
];

async function seedDemo() {
  const { default: pg } = await import(
    join(root, 'services/tenancy-billing/node_modules/pg/lib/index.js')
  );
  const tenancy = byName.tenancy.env;
  const client = new pg.Client({ connectionString: tenancy.MIGRATIONS_DATABASE_URL });
  await client.connect();
  try {
    for (const org of DEMO) {
      const found = await client.query('SELECT tenant_id FROM tenants WHERE slug = $1', [org.slug]);
      let tenantId = found.rows[0]?.tenant_id;
      if (!tenantId) {
        const out = run(
          'node',
          [
            join(root, 'services/tenancy-billing/dist/seed.js'),
            '--slug',
            org.slug,
            '--name',
            org.name,
            '--cell',
            tenancy.CELL_ID,
          ],
          tenancy,
        );
        tenantId = JSON.parse(out).tenantId;
      }
      for (const owner of org.owners) {
        run(
          'node',
          [
            join(root, 'services/identity/dist/bootstrap-cli.js'),
            '--tenant-id',
            tenantId,
            '--cell',
            byName.identity.env.CELL_ID,
            '--owner-email',
            owner.email,
            '--owner-name',
            owner.name,
          ],
          byName.identity.env,
        );
      }
      const base = byName.gateway.env.PLATFORM_BASE_DOMAIN;
      console.log(
        `demo: ${org.name} at http://${org.slug}.${base}:3000 (owners: ${org.owners.map((o) => o.email).join(', ')})`,
      );
    }
  } finally {
    await client.end();
  }
}
if (demo) await seedDemo();

const children = [];
function start(name, command, args, env, cwd) {
  const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const prefix = `[${name}]`.padEnd(11);
  for (const stream of [child.stdout, child.stderr]) {
    let buffer = '';
    stream.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) process.stdout.write(`${prefix}${line}\n`);
    });
  }
  child.on('exit', (code, signal) => {
    if (!stopping) {
      console.error(`${prefix}exited (${signal ?? code}); stopping the stack`);
      stop(1);
    }
  });
  children.push(child);
}

let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill('SIGTERM');
  setTimeout(() => process.exit(code), 3000).unref();
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

for (const service of services) {
  start(service.name, 'node', ['dist/main.js'], service.env, join(root, service.dir));
}
const web = join(root, 'apps/web');
if (existsSync(join(web, 'out', '_security-headers.json'))) {
  const gatewayAddress = byName.gateway.env.HTTP_BIND_ADDRESS ?? '127.0.0.1:8080';
  start(
    'web',
    'node',
    ['scripts/serve.mjs'],
    { ...process.env, BLOOMONN_DEV_GATEWAY: `http://${gatewayAddress}` },
    web,
  );
} else {
  console.log(
    'web: no build found (pnpm --filter @bloomonn/web build); start it with `pnpm --filter @bloomonn/web dev`.',
  );
}
