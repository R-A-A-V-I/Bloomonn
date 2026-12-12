import pg from 'pg';

export interface RlsViolation {
  readonly table: string;
  readonly problem: string;
}

/**
 * Checks every table that has a `tenant_id` column. Each must have row-level security enabled and
 * forced, and at least one policy. Run after migrations, in CI and in the isolation suite.
 */
export async function findRowLevelSecurityViolations(
  connectionString: string,
): Promise<RlsViolation[]> {
  const client = new pg.Client({ connectionString, application_name: 'bloomonn-rls-audit' });
  await client.connect();
  try {
    const result = await client.query<{
      table_name: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
      policies: string;
    }>(
      `SELECT format('%I.%I', n.nspname, c.relname) AS table_name,
              c.relrowsecurity,
              c.relforcerowsecurity,
              (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid)::text AS policies
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
        WHERE c.relkind IN ('r', 'p')
          AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        ORDER BY 1`,
    );
    const violations: RlsViolation[] = [];
    for (const row of result.rows) {
      if (!row.relrowsecurity) {
        violations.push({ table: row.table_name, problem: 'row level security is not enabled' });
      }
      if (!row.relforcerowsecurity) {
        violations.push({ table: row.table_name, problem: 'row level security is not forced' });
      }
      if (row.policies === '0') {
        violations.push({ table: row.table_name, problem: 'no policies defined' });
      }
    }
    return violations;
  } finally {
    await client.end();
  }
}
