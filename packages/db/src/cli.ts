#!/usr/bin/env node
/**
 * bloomonn-migrate <up|down|status|verify-rls> --dir <folder> [--steps n]
 * Reads the owner-role connection string from MIGRATIONS_DATABASE_URL.
 */
import { parseArgs } from 'node:util';
import { Migrator } from './migrations.js';
import { findRowLevelSecurityViolations } from './rls-audit.js';

function write(line: string): void {
  process.stdout.write(`${line}\n`);
}

async function main(): Promise<number> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      dir: { type: 'string' },
      steps: { type: 'string', default: '1' },
    },
  });
  const command = positionals[0];
  const connectionString = process.env['MIGRATIONS_DATABASE_URL'];
  if (!connectionString) {
    process.stderr.write('MIGRATIONS_DATABASE_URL is not set\n');
    return 2;
  }

  if (command === 'verify-rls') {
    const violations = await findRowLevelSecurityViolations(connectionString);
    violations.forEach((violation) => write(`FAIL ${violation.table}: ${violation.problem}`));
    write(violations.length === 0 ? 'All tenant tables enforce row level security.' : '');
    return violations.length === 0 ? 0 : 1;
  }

  if (!values.dir) {
    process.stderr.write('--dir is required\n');
    return 2;
  }
  const migrator = new Migrator({ connectionString, directory: values.dir });
  switch (command) {
    case 'up': {
      const applied = await migrator.up();
      write(applied.length ? `Applied: ${applied.join(', ')}` : 'Already up to date.');
      return 0;
    }
    case 'down': {
      const reverted = await migrator.down(Number(values.steps));
      write(reverted.length ? `Rolled back: ${reverted.join(', ')}` : 'Nothing to roll back.');
      return 0;
    }
    case 'status': {
      for (const row of await migrator.status()) {
        const state = row.appliedAt ? `applied ${row.appliedAt.toISOString()}` : 'pending';
        write(`${String(row.version).padStart(4, '0')}_${row.name}  ${state}`);
      }
      return 0;
    }
    default:
      process.stderr.write('Usage: bloomonn-migrate <up|down|status|verify-rls> --dir <folder>\n');
      return 2;
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  },
);
