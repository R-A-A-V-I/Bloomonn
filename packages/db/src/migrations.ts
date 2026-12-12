import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';

/**
 * Plain-SQL migrations, owned per service (ADR-0005).
 *
 * Files live in one folder as pairs:
 *   0001_create_tenants.up.sql
 *   0001_create_tenants.down.sql
 * Every migration must have a down file, so every change has a documented rollback.
 * Each file runs in its own transaction. An advisory lock stops two runners racing.
 * Applied files are checksummed: editing a file after it ran is an error.
 */

export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly up: string;
  readonly down: string;
  readonly checksum: string;
}

export interface MigrationStatus {
  readonly version: number;
  readonly name: string;
  readonly appliedAt: Date | undefined;
}

export interface MigratorOptions {
  /** Owner-role connection string. Never the runtime `_app` role. */
  connectionString: string;
  directory: string;
  /** Bookkeeping table. Default `schema_migrations`. */
  tableName?: string;
}

const FILE = /^(\d{4})_([a-z0-9_]+)\.(up|down)\.sql$/;
const TABLE = /^[a-z_][a-z0-9_]{0,62}$/;
const LOCK_KEY = 72_616_172; // stable advisory lock id for migrations

export class MigrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MigrationError';
  }
}

export async function loadMigrations(directory: string): Promise<Migration[]> {
  const files = (await readdir(directory)).filter((file) => file.endsWith('.sql'));
  const byVersion = new Map<number, { name: string; up?: string; down?: string }>();
  for (const file of files) {
    const match = FILE.exec(file);
    if (!match) {
      throw new MigrationError(`Migration file name not recognised: ${file}`);
    }
    const [, versionText, name, direction] = match as unknown as [
      string,
      string,
      string,
      'up' | 'down',
    ];
    const version = Number(versionText);
    const entry = byVersion.get(version) ?? { name };
    if (entry.name !== name) {
      throw new MigrationError(`Version ${versionText} has two names: ${entry.name} and ${name}`);
    }
    entry[direction] = await readFile(join(directory, file), 'utf8');
    byVersion.set(version, entry);
  }
  const migrations = [...byVersion.entries()]
    .sort(([a], [b]) => a - b)
    .map(([version, entry]) => {
      if (entry.up === undefined || entry.down === undefined) {
        throw new MigrationError(
          `Migration ${version}_${entry.name} needs both .up.sql and .down.sql files`,
        );
      }
      return {
        version,
        name: entry.name,
        up: entry.up,
        down: entry.down,
        checksum: createHash('sha256').update(entry.up).digest('hex'),
      };
    });
  migrations.forEach((migration, index) => {
    if (migration.version !== index + 1) {
      throw new MigrationError(
        `Migration versions must be contiguous from 0001; expected ${index + 1}, found ${migration.version}`,
      );
    }
  });
  return migrations;
}

export class Migrator {
  private readonly table: string;

  constructor(private readonly options: MigratorOptions) {
    const table = options.tableName ?? 'schema_migrations';
    if (!TABLE.test(table)) {
      throw new MigrationError(`Unsafe migrations table name: ${table}`);
    }
    this.table = table;
  }

  /** Applies all pending migrations. Returns the versions applied. */
  async up(): Promise<number[]> {
    const migrations = await loadMigrations(this.options.directory);
    return this.locked(async (client) => {
      const applied = await this.applied(client);
      this.verifyChecksums(migrations, applied);
      const done: number[] = [];
      for (const migration of migrations) {
        if (applied.has(migration.version)) continue;
        await this.inTransaction(client, async () => {
          await client.query(migration.up);
          await client.query(
            `INSERT INTO ${this.table} (version, name, checksum) VALUES ($1, $2, $3)`,
            [migration.version, migration.name, migration.checksum],
          );
        });
        done.push(migration.version);
      }
      return done;
    });
  }

  /** Rolls back the latest `steps` applied migrations. Returns the versions rolled back. */
  async down(steps = 1): Promise<number[]> {
    if (!Number.isInteger(steps) || steps < 1) {
      throw new MigrationError('steps must be a positive integer');
    }
    const migrations = await loadMigrations(this.options.directory);
    const byVersion = new Map(migrations.map((migration) => [migration.version, migration]));
    return this.locked(async (client) => {
      const applied = await this.applied(client);
      this.verifyChecksums(migrations, applied);
      const targets = [...applied.keys()].sort((a, b) => b - a).slice(0, steps);
      for (const version of targets) {
        const migration = byVersion.get(version);
        if (!migration) {
          throw new MigrationError(`Applied migration ${version} has no file to roll back with`);
        }
        await this.inTransaction(client, async () => {
          await client.query(migration.down);
          await client.query(`DELETE FROM ${this.table} WHERE version = $1`, [version]);
        });
      }
      return targets;
    });
  }

  async status(): Promise<MigrationStatus[]> {
    const migrations = await loadMigrations(this.options.directory);
    return this.locked(async (client) => {
      const applied = await this.applied(client);
      return migrations.map((migration) => ({
        version: migration.version,
        name: migration.name,
        appliedAt: applied.get(migration.version)?.appliedAt,
      }));
    });
  }

  private verifyChecksums(
    migrations: readonly Migration[],
    applied: Map<number, { checksum: string; appliedAt: Date }>,
  ): void {
    for (const migration of migrations) {
      const row = applied.get(migration.version);
      if (row && row.checksum !== migration.checksum) {
        throw new MigrationError(
          `Migration ${migration.version}_${migration.name} was edited after it was applied. Add a new migration instead.`,
        );
      }
    }
  }

  private async applied(
    client: pg.Client,
  ): Promise<Map<number, { checksum: string; appliedAt: Date }>> {
    await client.query(
      `CREATE TABLE IF NOT EXISTS ${this.table} (
         version integer PRIMARY KEY,
         name text NOT NULL,
         checksum text NOT NULL,
         applied_at timestamptz NOT NULL DEFAULT now()
       )`,
    );
    const result = await client.query<{ version: number; checksum: string; applied_at: Date }>(
      `SELECT version, checksum, applied_at FROM ${this.table}`,
    );
    return new Map(
      result.rows.map((row) => [
        row.version,
        { checksum: row.checksum, appliedAt: row.applied_at },
      ]),
    );
  }

  private async inTransaction(client: pg.Client, fn: () => Promise<void>): Promise<void> {
    await client.query('BEGIN');
    try {
      await fn();
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  }

  private async locked<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
    const client = new pg.Client({
      connectionString: this.options.connectionString,
      application_name: 'bloomonn-migrate',
    });
    await client.connect();
    try {
      await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
      try {
        return await fn(client);
      } finally {
        await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]);
      }
    } finally {
      await client.end();
    }
  }
}
