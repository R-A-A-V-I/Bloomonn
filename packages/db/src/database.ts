import pg from 'pg';
import type { z } from 'zod';
import { getTenantContext } from '@bloomonn/tenant-context';
import { compile, type SqlFragment } from './sql.js';

export interface QueryExecutor {
  /** Rows validated against `schema`. */
  many<S extends z.ZodType>(schema: S, query: SqlFragment): Promise<z.infer<S>[]>;
  /** Exactly one row, or throws NotFoundError / TooManyRowsError. */
  one<S extends z.ZodType>(schema: S, query: SqlFragment): Promise<z.infer<S>>;
  /** Zero or one row. */
  maybeOne<S extends z.ZodType>(schema: S, query: SqlFragment): Promise<z.infer<S> | undefined>;
  /** Statement without returned rows. Resolves to the affected row count. */
  execute(query: SqlFragment): Promise<number>;
}

export class NotFoundError extends Error {
  constructor() {
    super('Expected one row, found none');
    this.name = 'NotFoundError';
  }
}

export class TooManyRowsError extends Error {
  constructor(count: number) {
    super(`Expected at most one row, found ${count}`);
    this.name = 'TooManyRowsError';
  }
}

export class CellMismatchError extends Error {
  constructor(databaseCell: string, tenantCell: string) {
    super(`Tenant belongs to cell "${tenantCell}" but this database serves cell "${databaseCell}"`);
    this.name = 'CellMismatchError';
  }
}

export class UnsafeRuntimeRoleError extends Error {
  constructor(reason: string) {
    super(`Database role is not safe for runtime use: ${reason}`);
    this.name = 'UnsafeRuntimeRoleError';
  }
}

export interface DatabaseOptions {
  /** Connection string for the service's runtime (`_app`) role. */
  connectionString: string;
  /** The cell this database belongs to (ADR-0006). */
  cellId: string;
  applicationName: string;
  maxConnections?: number;
  /** Per-statement timeout inside transactions, in milliseconds. Default 15000. */
  statementTimeoutMs?: number;
}

function executor(client: pg.PoolClient): QueryExecutor {
  const rows = async (query: SqlFragment): Promise<unknown[]> => {
    const { text, values } = compile(query);
    const result = await client.query(text, values);
    return result.rows;
  };
  return {
    async many(schema, query) {
      return (await rows(query)).map((row) => schema.parse(row));
    },
    async one(schema, query) {
      const result = await rows(query);
      if (result.length === 0) throw new NotFoundError();
      if (result.length > 1) throw new TooManyRowsError(result.length);
      return schema.parse(result[0]);
    },
    async maybeOne(schema, query) {
      const result = await rows(query);
      if (result.length > 1) throw new TooManyRowsError(result.length);
      return result.length === 0 ? undefined : schema.parse(result[0]);
    },
    async execute(query) {
      const { text, values } = compile(query);
      const result = await client.query(text, values);
      return result.rowCount ?? 0;
    },
  };
}

export class Database {
  private readonly pool: pg.Pool;
  private readonly cellId: string;
  private readonly statementTimeoutMs: number;

  constructor(options: DatabaseOptions) {
    this.pool = new pg.Pool({
      connectionString: options.connectionString,
      application_name: options.applicationName,
      max: options.maxConnections ?? 10,
    });
    this.cellId = options.cellId;
    this.statementTimeoutMs = options.statementTimeoutMs ?? 15_000;
  }

  /**
   * Runs `fn` in a transaction scoped to the current tenant context. Sets `app.tenant_id`,
   * `app.actor_id` and `app.correlation_id` for this transaction only, so RLS policies apply and
   * nothing carries over to the next user of the pooled connection.
   */
  async withTenantTransaction<T>(fn: (tx: QueryExecutor) => Promise<T>): Promise<T> {
    const context = getTenantContext();
    if (context.cellId !== this.cellId) {
      throw new CellMismatchError(this.cellId, context.cellId);
    }
    return this.transaction(async (client) => {
      await client.query(
        `SELECT set_config('app.tenant_id', $1, true),
                set_config('app.actor_id', $2, true),
                set_config('app.correlation_id', $3, true)`,
        [context.tenantId, `${context.actor.type}:${context.actor.id}`, context.correlationId],
      );
      return fn(executor(client));
    });
  }

  /**
   * Runs `fn` with no tenant set. Tenant tables return no rows here because RLS fails closed.
   * Use only for platform tables that no tenant owns, such as the tenant registry.
   */
  async withPlatformTransaction<T>(fn: (tx: QueryExecutor) => Promise<T>): Promise<T> {
    return this.transaction((client) => fn(executor(client)));
  }

  /**
   * Refuses a role that could bypass row-level security: a superuser, a role with BYPASSRLS, or a
   * role that owns tables (owners skip RLS unless it is forced). Call once at service start.
   */
  async assertSafeRuntimeRole(): Promise<void> {
    const client = await this.pool.connect();
    try {
      const role = await client.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
        'SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user',
      );
      const row = role.rows[0];
      if (!row) throw new UnsafeRuntimeRoleError('current role not found');
      if (row.rolsuper) throw new UnsafeRuntimeRoleError('role is a superuser');
      if (row.rolbypassrls) throw new UnsafeRuntimeRoleError('role has BYPASSRLS');
      const owned = await client.query<{ count: string }>(
        `SELECT count(*)::text AS count
           FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE c.relowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)
            AND c.relkind IN ('r', 'p')
            AND n.nspname NOT IN ('pg_catalog', 'information_schema')`,
      );
      if (owned.rows[0]?.count !== '0') {
        throw new UnsafeRuntimeRoleError('role owns tables; connect with the _app role');
      }
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  private async transaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('statement_timeout', $1, true)`, [
        String(this.statementTimeoutMs),
      ]);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}
