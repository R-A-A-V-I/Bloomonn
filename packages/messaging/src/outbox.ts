import { z } from 'zod';
import { topicFor, type EventEnvelope } from '@bloomonn/contracts';
import { sql, type Database, type QueryExecutor } from '@bloomonn/db';

/** Anything that can deliver a message to Kafka. The Kafka adapter implements it. */
export interface MessageProducer {
  send(message: OutgoingMessage): Promise<void>;
}

export interface OutgoingMessage {
  topic: string;
  /** Partition key. Tenant ID by default, so each tenant's events stay in order. */
  key: string;
  value: string;
  headers: Record<string, string>;
}

/**
 * Adds an event to the outbox inside the caller's tenant transaction. The event is published only
 * if the business change commits, and is never lost if Kafka is down.
 */
export async function addToOutbox(tx: QueryExecutor, event: EventEnvelope): Promise<void> {
  await tx.execute(sql`
    INSERT INTO outbox_events (tenant_id, event_id, topic, message_key, envelope)
    VALUES (${event.tenantId}, ${event.eventId}, ${topicFor(event.eventType, event.schemaVersion)},
            ${event.tenantId}, ${JSON.stringify(event)}::jsonb)`);
}

const pendingRow = z.object({
  tenant_id: z.string(),
  event_id: z.string(),
  topic: z.string(),
  message_key: z.string(),
  envelope: z.record(z.string(), z.unknown()),
  attempts: z.number().int(),
});

export interface RelayOptions {
  batchSize?: number;
  /** After this many failed attempts an event is marked failed and alerts should fire. Default 10. */
  maxAttempts?: number;
  /** Base backoff in milliseconds, doubled per attempt, capped at 5 minutes. Default 1000. */
  backoffMs?: number;
  onFailure?: (eventId: string, error: unknown) => void;
}

export interface RelayResult {
  published: number;
  retried: number;
  failed: number;
}

/**
 * Publishes pending outbox rows. Safe to run in several replicas: rows are claimed with
 * FOR UPDATE SKIP LOCKED. Consumers must still de-duplicate, because a crash after publishing and
 * before marking can resend an event.
 */
export class OutboxRelay {
  private readonly batchSize: number;
  private readonly maxAttempts: number;
  private readonly backoffMs: number;

  constructor(
    private readonly database: Database,
    private readonly producer: MessageProducer,
    private readonly options: RelayOptions = {},
  ) {
    this.batchSize = options.batchSize ?? 100;
    this.maxAttempts = options.maxAttempts ?? 10;
    this.backoffMs = options.backoffMs ?? 1_000;
  }

  async runOnce(): Promise<RelayResult> {
    return this.database.withPlatformTransaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.outbox_relay', 'on', true)`);
      const rows = await tx.many(
        pendingRow,
        sql`SELECT tenant_id, event_id, topic, message_key, envelope, attempts
              FROM outbox_events
             WHERE published_at IS NULL AND failed_at IS NULL AND next_attempt_at <= now()
             ORDER BY created_at
             LIMIT ${this.batchSize}
             FOR UPDATE SKIP LOCKED`,
      );
      const result: RelayResult = { published: 0, retried: 0, failed: 0 };
      for (const row of rows) {
        const envelope = row.envelope as Partial<EventEnvelope>;
        try {
          await this.producer.send({
            topic: row.topic,
            key: row.message_key,
            value: JSON.stringify(row.envelope),
            headers: {
              'event-id': row.event_id,
              'event-type': String(envelope.eventType ?? ''),
              'schema-version': String(envelope.schemaVersion ?? ''),
              'tenant-id': row.tenant_id,
              'correlation-id': String(envelope.correlationId ?? ''),
            },
          });
          await tx.execute(sql`
            UPDATE outbox_events SET published_at = now(), attempts = attempts + 1, last_error = NULL
             WHERE tenant_id = ${row.tenant_id} AND event_id = ${row.event_id}`);
          result.published += 1;
        } catch (error) {
          const attempts = row.attempts + 1;
          const message = error instanceof Error ? error.message.slice(0, 500) : 'unknown error';
          if (attempts >= this.maxAttempts) {
            await tx.execute(sql`
              UPDATE outbox_events SET attempts = ${attempts}, last_error = ${message}, failed_at = now()
               WHERE tenant_id = ${row.tenant_id} AND event_id = ${row.event_id}`);
            this.options.onFailure?.(row.event_id, error);
            result.failed += 1;
          } else {
            const delayMs = Math.min(this.backoffMs * 2 ** (attempts - 1), 300_000);
            await tx.execute(sql`
              UPDATE outbox_events
                 SET attempts = ${attempts}, last_error = ${message},
                     next_attempt_at = now() + make_interval(secs => ${delayMs / 1000})
               WHERE tenant_id = ${row.tenant_id} AND event_id = ${row.event_id}`);
            result.retried += 1;
          }
        }
      }
      return result;
    });
  }
}
