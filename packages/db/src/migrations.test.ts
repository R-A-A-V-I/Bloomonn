import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadMigrations, MigrationError } from './migrations.js';

async function folder(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'bloomonn-migrations-'));
  await Promise.all(Object.entries(files).map(([name, body]) => writeFile(join(dir, name), body)));
  return dir;
}

describe('loadMigrations', () => {
  it('loads ordered pairs with checksums', async () => {
    const dir = await folder({
      '0002_add_index.up.sql': 'CREATE INDEX x ON t (a);',
      '0002_add_index.down.sql': 'DROP INDEX x;',
      '0001_create_t.up.sql': 'CREATE TABLE t (a int);',
      '0001_create_t.down.sql': 'DROP TABLE t;',
    });
    const migrations = await loadMigrations(dir);
    expect(migrations.map((m) => `${m.version}_${m.name}`)).toEqual(['1_create_t', '2_add_index']);
    expect(migrations[0]?.checksum).toMatch(/^[0-9a-f]{64}$/);
  });

  it('requires a down file for every migration', async () => {
    const dir = await folder({ '0001_create_t.up.sql': 'CREATE TABLE t (a int);' });
    await expect(loadMigrations(dir)).rejects.toThrow(MigrationError);
  });

  it('rejects gaps in versions', async () => {
    const dir = await folder({
      '0001_a.up.sql': 'SELECT 1;',
      '0001_a.down.sql': 'SELECT 1;',
      '0003_c.up.sql': 'SELECT 1;',
      '0003_c.down.sql': 'SELECT 1;',
    });
    await expect(loadMigrations(dir)).rejects.toThrow(/contiguous/);
  });

  it('rejects badly named files', async () => {
    const dir = await folder({ 'create.sql': 'SELECT 1;' });
    await expect(loadMigrations(dir)).rejects.toThrow(/not recognised/);
  });
});
