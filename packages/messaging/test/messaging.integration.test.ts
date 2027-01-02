/**
 * Needs the local stack (infra/docker): TEST_DB_OWNER_URL, TEST_DB_APP_URL and TEST_KAFKA_BROKERS.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEvent, type EventEnvelope } from '@bloomonn/contracts';
import { Database, sql } from '@bloomonn/db';
import { runWithTenantContext } from '@bloomonn/tenant-context';
import {
  addToOutbox,
  IdempotentConsumer,
  KafkaConsumer,
  KafkaProducer,
  OutboxRelay,
  outboxMigration,
  type MessageProducer,
  type OutgoingMessage,
} from '../src/index.js';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be set for integration tests`);
  return value;
}

const ownerUrl = required('TEST_DB_OWNER_URL');
/** A schema of its own: the services' real outbox tables live in `public` of the same database. */
const schema = `messaging_it_${randomBytes(4).toString('hex')}`;
const inSchema = (url: string) => {
  const parsed = new URL(url);
  parsed.searchParams.set('options', `-c search_path=${schema}`);
  return parsed.toString();
};
const appUrl = inSchema(required('TEST_DB_APP_URL'));
const brokers = required('TEST_KAFKA_BROKERS').split(',');
const CELL = 'cell-test';
const A = randomUUID();
const B = randomUUID();
const ctx = (tenantId: string) => ({
  tenantId,
  cellId: CELL,
  actor: { type: 'user' as const, id: 'u-1' },
  correlationId: `corr-${randomUUID()}`,
});

class RecordingProducer implements MessageProducer {
  readonly sent: OutgoingMessage[] = [];
  failuresLeft = 0;
  async send(message: OutgoingMessage): Promise<void> {
    if (this.failuresLeft > 0) {
      this.failuresLeft -= 1;
      throw new Error('broker unavailable');
    }
    this.sent.push(message);
  }
}

let owner: pg.Client;
let db: Database;

async function ownerQuery(text: string): Promise<void> {
  await owner.query(text);
}

beforeAll(async () => {
  owner = new pg.Client({ connectionString: ownerUrl });
  await owner.connect();
  const appRole = new URL(appUrl).username;
  await ownerQuery(`CREATE SCHEMA ${schema};
    GRANT USAGE ON SCHEMA ${schema} TO "${appRole}";
    ALTER DEFAULT PRIVILEGES IN SCHEMA ${schema} GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "${appRole}";
    ALTER DEFAULT PRIVILEGES IN SCHEMA ${schema} GRANT USAGE, SELECT ON SEQUENCES TO "${appRole}";
    SET search_path = ${schema}`);
  await ownerQuery(outboxMigration.up);
  db = new Database({
    connectionString: appUrl,
    cellId: CELL,
    applicationName: 'messaging-it',
    maxConnections: 2,
  });
});

afterAll(async () => {
  await db.close();
  await ownerQuery(outboxMigration.down);
  await ownerQuery(`DROP SCHEMA ${schema} CASCADE`);
  await owner.end();
});

const newEvent = (tenantId: string, verb = 'activated'): EventEnvelope =>
  runWithTenantContext(ctx(tenantId), () =>
    createEvent({
      eventType: `tenancy.tenant.${verb}`,
      schemaVersion: 1,
      payload: { ref: tenantId },
    }),
  );

const enqueue = (event: EventEnvelope, fail = false) =>
  runWithTenantContext(ctx(event.tenantId), () =>
    db.withTenantTransaction(async (tx) => {
      await addToOutbox(tx, event);
      if (fail) throw new Error('business change failed');
    }),
  );

describe('transactional outbox', () => {
  it('publishes committed events from every tenant, keyed by tenant', async () => {
    const producer = new RecordingProducer();
    const a = newEvent(A);
    const b = newEvent(B);
    await enqueue(a);
    await enqueue(b);
    const result = await new OutboxRelay(db, producer).runOnce();
    expect(result).toEqual({ published: 2, retried: 0, failed: 0 });
    expect(producer.sent.map((m) => [m.topic, m.key])).toEqual([
      ['tenancy.tenant.v1', A],
      ['tenancy.tenant.v1', B],
    ]);
    expect(producer.sent[0]?.headers['event-id']).toBe(a.eventId);
    expect(await new OutboxRelay(db, producer).runOnce()).toEqual({
      published: 0,
      retried: 0,
      failed: 0,
    });
  });

  it('drops the event when the business transaction rolls back', async () => {
    const producer = new RecordingProducer();
    await expect(enqueue(newEvent(A), true)).rejects.toThrow('business change failed');
    expect((await new OutboxRelay(db, producer).runOnce()).published).toBe(0);
  });

  it('backs off on broker errors and marks the event failed after max attempts', async () => {
    const producer = new RecordingProducer();
    producer.failuresLeft = 10;
    const failures: string[] = [];
    const event = newEvent(A, 'suspended');
    await enqueue(event);
    const relay = new OutboxRelay(db, producer, {
      maxAttempts: 2,
      backoffMs: 1,
      onFailure: (id) => failures.push(id),
    });
    expect(await relay.runOnce()).toEqual({ published: 0, retried: 1, failed: 0 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await relay.runOnce()).toEqual({ published: 0, retried: 0, failed: 1 });
    expect(failures).toEqual([event.eventId]);
  });

  it('keeps tenant isolation for business code reading the outbox', async () => {
    const rows = await runWithTenantContext(ctx(B), () =>
      db.withTenantTransaction((tx) =>
        tx.execute(sql`UPDATE outbox_events SET last_error = 'x' WHERE tenant_id = ${A}`),
      ),
    );
    expect(rows).toBe(0);
  });
});

describe('idempotent consumer', () => {
  it('processes each event once, in the event tenant context and transaction', async () => {
    const seen: string[] = [];
    const consumer = new IdempotentConsumer(
      db,
      new RecordingProducer(),
      async (event) => {
        seen.push(event.eventId);
      },
      { consumerGroup: 'audit-writer' },
    );
    const event = newEvent(A);
    const message = { topic: 'tenancy.tenant.v1', value: JSON.stringify(event) };
    expect(await consumer.handle(message)).toBe('processed');
    expect(await consumer.handle(message)).toBe('duplicate');
    expect(seen).toEqual([event.eventId]);
  });

  it('rolls back and retries a failing handler, then dead-letters it', async () => {
    const dlq = new RecordingProducer();
    let calls = 0;
    const consumer = new IdempotentConsumer(
      db,
      dlq,
      async () => {
        calls += 1;
        throw new Error('handler failed');
      },
      { consumerGroup: 'audit-writer', maxAttempts: 3, backoffMs: 1 },
    );
    const event = newEvent(A);
    expect(
      await consumer.handle({ topic: 'tenancy.tenant.v1', value: JSON.stringify(event) }),
    ).toBe('dead_lettered');
    expect(calls).toBe(3);
    expect(dlq.sent[0]?.topic).toBe('tenancy.tenant.v1.dlq.audit-writer');
    // Nothing was recorded, so a fixed handler can still process a replay.
    const replay = new IdempotentConsumer(db, dlq, async () => undefined, {
      consumerGroup: 'audit-writer',
    });
    expect(await replay.handle({ topic: 'tenancy.tenant.v1', value: JSON.stringify(event) })).toBe(
      'processed',
    );
  });

  it('dead-letters an event for another cell without retrying', async () => {
    const dlq = new RecordingProducer();
    let calls = 0;
    const consumer = new IdempotentConsumer(
      db,
      dlq,
      async () => {
        calls += 1;
      },
      { consumerGroup: 'audit-writer', maxAttempts: 5, backoffMs: 1000 },
    );
    const event = { ...newEvent(A), cellId: 'cell-elsewhere' };
    const started = Date.now();
    expect(
      await consumer.handle({ topic: 'tenancy.tenant.v1', value: JSON.stringify(event) }),
    ).toBe('dead_lettered');
    expect(calls).toBe(0);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(dlq.sent[0]?.headers?.['dlq-reason']).toContain('cell-elsewhere');
  });

  it('dead-letters malformed messages without running the handler', async () => {
    const dlq = new RecordingProducer();
    const consumer = new IdempotentConsumer(
      db,
      dlq,
      async () => {
        throw new Error('must not run');
      },
      { consumerGroup: 'audit-writer' },
    );
    expect(await consumer.handle({ topic: 'tenancy.tenant.v1', value: '{"tenantId":"x"}' })).toBe(
      'dead_lettered',
    );
    expect(dlq.sent).toHaveLength(1);
  });
});

describe('Kafka adapter', () => {
  it('round-trips a message through the local broker', async () => {
    const topic = `it.messaging.v${Date.now()}`;
    const { KafkaJS } = await import('@confluentinc/kafka-javascript');
    const kafkaAdmin = new KafkaJS.Kafka({ kafkaJS: { brokers, clientId: 'it-admin' } }).admin();
    await kafkaAdmin.connect();
    await kafkaAdmin.createTopics({ topics: [{ topic, numPartitions: 1, replicationFactor: 1 }] });

    const producer = new KafkaProducer({ brokers, clientId: 'it-producer' });
    await producer.connect();
    const event = newEvent(A);
    await producer.send({
      topic,
      key: A,
      value: JSON.stringify(event),
      headers: { 'event-id': event.eventId },
    });
    await producer.disconnect();

    const consumer = new KafkaConsumer({
      brokers,
      clientId: 'it-consumer',
      groupId: `it-${randomUUID()}`,
    });
    const received = await new Promise<{ value: string; headers?: Record<string, string> }>(
      (resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('no message within 30 s')), 30_000);
        void consumer.start([topic], async (message) => {
          clearTimeout(timer);
          resolve(message);
        });
      },
    );
    await consumer.stop();
    await kafkaAdmin.deleteTopics({ topics: [topic] });
    await kafkaAdmin.disconnect();
    expect(JSON.parse(received.value)).toMatchObject({ eventId: event.eventId, tenantId: A });
    expect(received.headers?.['event-id']).toBe(event.eventId);
  }, 60_000);
});
