import { z } from 'zod';
import { sql, type QueryExecutor, type SqlFragment } from '@bloomonn/db';

export const auditRow = z.object({
  seq: z.coerce.number(),
  event_id: z.string(),
  event_type: z.string(),
  schema_version: z.number(),
  occurred_at: z.date(),
  recorded_at: z.date(),
  actor_type: z.string(),
  actor_id: z.string(),
  correlation_id: z.string(),
  causation_id: z.string().nullable(),
  payload: z.unknown(),
  prev_hash: z.instanceof(Buffer),
  hash: z.instanceof(Buffer),
});

export type AuditRow = z.infer<typeof auditRow>;

const headRow = z.object({ last_seq: z.coerce.number(), last_hash: z.instanceof(Buffer) });

const columns = sql`seq, event_id::text, event_type, schema_version, occurred_at, recorded_at,
  actor_type, actor_id, correlation_id, causation_id, payload, prev_hash, hash`;

const currentTenant = sql`nullif(current_setting('app.tenant_id', true), '')::uuid`;

/** Queries run in the caller's tenant transaction; RLS scopes every row to the tenant. */
export const auditLog = {
  /** Locks this tenant's chain head, creating it at the genesis hash on first use. */
  async lockHead(
    tx: QueryExecutor,
    genesis: Buffer,
  ): Promise<{ lastSeq: number; lastHash: Buffer }> {
    await tx.execute(sql`
      INSERT INTO audit_chain_heads (tenant_id, last_seq, last_hash)
      VALUES (${currentTenant}, 0, ${genesis})
      ON CONFLICT (tenant_id) DO NOTHING`);
    const head = await tx.one(
      headRow,
      sql`SELECT last_seq, last_hash FROM audit_chain_heads WHERE tenant_id = ${currentTenant} FOR UPDATE`,
    );
    return { lastSeq: head.last_seq, lastHash: head.last_hash };
  },

  async contains(tx: QueryExecutor, eventId: string): Promise<boolean> {
    const row = await tx.maybeOne(
      z.object({ found: z.literal(1) }),
      sql`SELECT 1 AS found FROM audit_events WHERE tenant_id = ${currentTenant} AND event_id = ${eventId}`,
    );
    return row !== undefined;
  },

  async head(tx: QueryExecutor): Promise<{ lastSeq: number; lastHash: Buffer } | undefined> {
    const head = await tx.maybeOne(
      headRow,
      sql`SELECT last_seq, last_hash FROM audit_chain_heads WHERE tenant_id = ${currentTenant}`,
    );
    return head ? { lastSeq: head.last_seq, lastHash: head.last_hash } : undefined;
  },

  async append(
    tx: QueryExecutor,
    entry: {
      seq: number;
      eventId: string;
      eventType: string;
      schemaVersion: number;
      sourceTopic: string;
      occurredAt: string;
      actorType: string;
      actorId: string;
      correlationId: string;
      causationId: string | null;
      payload: unknown;
      prevHash: Buffer;
      hash: Buffer;
    },
  ): Promise<void> {
    await tx.execute(sql`
      INSERT INTO audit_events (tenant_id, seq, event_id, event_type, schema_version, source_topic,
                                occurred_at, actor_type, actor_id, correlation_id, causation_id,
                                payload, prev_hash, hash)
      VALUES (${currentTenant}, ${entry.seq}, ${entry.eventId}, ${entry.eventType},
              ${entry.schemaVersion}, ${entry.sourceTopic}, ${entry.occurredAt}, ${entry.actorType},
              ${entry.actorId}, ${entry.correlationId}, ${entry.causationId},
              ${JSON.stringify(entry.payload)}::jsonb, ${entry.prevHash}, ${entry.hash})`);
    await tx.execute(sql`
      UPDATE audit_chain_heads SET last_seq = ${entry.seq}, last_hash = ${entry.hash}, updated_at = now()
      WHERE tenant_id = ${currentTenant}`);
  },

  /** Newest first. `beforeSeq` continues a previous page. */
  async list(
    tx: QueryExecutor,
    filter: { eventTypePrefix?: string; actorId?: string; beforeSeq?: number; limit: number },
  ): Promise<AuditRow[]> {
    const conditions: SqlFragment[] = [sql`tenant_id = ${currentTenant}`];
    if (filter.eventTypePrefix) {
      // The prefix is validated to [a-z0-9_.]; only "_" is a LIKE wildcard among those.
      conditions.push(sql`event_type LIKE ${filter.eventTypePrefix.replaceAll('_', '\\_') + '%'}`);
    }
    if (filter.actorId) conditions.push(sql`actor_id = ${filter.actorId}`);
    if (filter.beforeSeq !== undefined) conditions.push(sql`seq < ${filter.beforeSeq}`);
    const where = sql.join(conditions, sql` AND `);
    return tx.many(
      auditRow,
      sql`SELECT ${columns} FROM audit_events WHERE ${where} ORDER BY seq DESC LIMIT ${filter.limit}`,
    );
  },

  /** Oldest first, for verification. */
  async range(tx: QueryExecutor, afterSeq: number, limit: number): Promise<AuditRow[]> {
    return tx.many(
      auditRow,
      sql`SELECT ${columns} FROM audit_events
          WHERE tenant_id = ${currentTenant} AND seq > ${afterSeq}
          ORDER BY seq ASC LIMIT ${limit}`,
    );
  },
};
