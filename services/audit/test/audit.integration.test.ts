/**
 * End to end: an event is written to the identity database's transactional outbox (as identity's
 * bootstrap does), the outbox publisher relays it to Kafka, and the real audit service consumes it into the tenant's hash chain, readable over gRPC by
 * that tenant only. Also covers duplicates, redaction, paging, append-only protection and tamper
 * detection.
 *
 * Needs the local stack and:
 *   TEST_AUDIT_DB_OWNER_URL / TEST_AUDIT_DB_APP_URL          audit database
 *   TEST_IDENTITY_DB_OWNER_URL / TEST_IDENTITY_DB_APP_URL    identity database (event producer)
 *   TEST_KAFKA_BROKERS
 */
import 'reflect-metadata';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEvent, EVENT_TOPICS, topicFor } from '@bloomonn/contracts';
import { Database, findRowLevelSecurityViolations, Migrator } from '@bloomonn/db';
import { contextToMetadata } from '@bloomonn/grpc';
import { addToOutbox, KafkaProducer, startOutboxPublisher } from '@bloomonn/messaging';
import { createLogger } from '@bloomonn/observability';
import { loadConfig } from '@bloomonn/service-kit';
import { runWithTenantContext, type TenantContext } from '@bloomonn/tenant-context';
import { auditEnvSchema } from '../src/config.js';
import { createAuditService, type AuditRuntime } from '../src/server.js';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be set for integration tests`);
  return value;
}

const here = dirname(fileURLToPath(import.meta.url));
const CELL = 'cell-test';
const brokers = required('TEST_KAFKA_BROKERS').split(',');
const auditOwnerUrl = required('TEST_AUDIT_DB_OWNER_URL');
const logger = createLogger({
  service: 'test',
  level: process.env['TEST_LOG_LEVEL'] === 'debug' ? 'debug' : 'fatal',
});
const A = randomUUID();
const B = randomUUID();
const ctx = (tenantId: string): TenantContext => ({
  tenantId,
  cellId: CELL,
  actor: { type: 'user', id: `user-${tenantId.slice(0, 8)}` },
  correlationId: `corr-${randomBytes(6).toString('hex')}`,
});

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
    });
  });
}

let audit: AuditRuntime;
let publisher: Awaited<ReturnType<typeof startOutboxPublisher>>;
let identityDb: Database;
let producer: KafkaProducer;
let client: grpc.Client;
let owner: pg.Client;

/** Runs a statement as the table owner within one tenant (RLS is forced, even for the owner). */
async function asOwner(tenantId: string, text: string): Promise<void> {
  await owner.query('BEGIN');
  try {
    await owner.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    await owner.query(text);
    await owner.query('COMMIT');
  } catch (error) {
    await owner.query('ROLLBACK');
    throw error;
  }
}

type Reply = Record<string, unknown>;
interface Entry {
  seq: string;
  eventId: string;
  eventType: string;
  actorId: string;
  payloadJson: string;
  hash: string;
}

function call(method: string, tenantId: string, request: object): Promise<Reply> {
  return runWithTenantContext(
    ctx(tenantId),
    () =>
      new Promise<Reply>((resolve, reject) => {
        const fn = (client as unknown as Record<string, (...args: unknown[]) => void>)[method];
        if (!fn) throw new Error(`no method ${method}`);
        fn.call(
          client,
          request,
          contextToMetadata(),
          (error: grpc.ServiceError | null, reply?: Reply) =>
            error ? reject(error) : resolve(reply ?? {}),
        );
      }),
  );
}

async function list(tenantId: string, request: object = {}) {
  const reply = await call('listAuditEvents', tenantId, { pageSize: 100, ...request });
  return { events: reply['events'] as Entry[], next: String(reply['nextPageToken']) };
}

async function waitFor(tenantId: string, count: number): Promise<Entry[]> {
  const deadline = Date.now() + 45_000;
  for (;;) {
    const { events } = await list(tenantId);
    if (events.length >= count) return events;
    if (Date.now() > deadline) throw new Error(`expected ${count} events, have ${events.length}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/** Publishes straight to Kafka, as any producer's outbox relay would. */
async function publish(tenantId: string, eventType: string, payload: Record<string, unknown>) {
  const event = runWithTenantContext(ctx(tenantId), () =>
    createEvent({ eventType, schemaVersion: 1, payload }),
  );
  await sendRaw(event);
  return event;
}

async function sendRaw(event: ReturnType<typeof createEvent>) {
  await producer.send({
    topic: topicFor(event.eventType, event.schemaVersion),
    key: event.tenantId,
    value: JSON.stringify(event),
    headers: { 'event-id': event.eventId, 'tenant-id': event.tenantId },
  });
}

beforeAll(async () => {
  await new Migrator({
    connectionString: auditOwnerUrl,
    directory: join(here, '..', 'migrations'),
  }).up();
  await new Migrator({
    connectionString: required('TEST_IDENTITY_DB_OWNER_URL'),
    directory: join(here, '..', '..', 'identity', 'migrations'),
  }).up();
  owner = new pg.Client({ connectionString: auditOwnerUrl });
  await owner.connect();

  const port = await freePort();
  audit = await createAuditService(
    loadConfig(auditEnvSchema, {
      NODE_ENV: 'test',
      CELL_ID: CELL,
      DATABASE_URL: required('TEST_AUDIT_DB_APP_URL'),
      GRPC_INSECURE_LOCAL: 'true',
      KAFKA_BROKERS: brokers.join(','),
      // Stable, so each run continues from the last committed offsets.
      AUDIT_CONSUMER_GROUP: 'audit-it',
      PAGE_CURSOR_SECRET: randomBytes(32).toString('base64'),
    }),
    logger,
    { grpcUrl: `127.0.0.1:${port}` },
  );
  await audit.start();

  identityDb = new Database({
    connectionString: required('TEST_IDENTITY_DB_APP_URL'),
    cellId: CELL,
    applicationName: 'audit-it-identity',
  });
  publisher = await startOutboxPublisher({
    database: identityDb,
    brokers,
    clientId: 'audit-it-identity',
    replicationFactor: 1,
    topics: EVENT_TOPICS.identity,
  });
  producer = new KafkaProducer({ brokers, clientId: 'audit-it-producer' });
  await producer.connect();

  const proto = fileURLToPath(
    import.meta.resolve('@bloomonn/contracts/proto/platform/audit/v1/audit.proto'),
  );
  const loaded = grpc.loadPackageDefinition(
    protoLoader.loadSync(proto, { longs: String, enums: String, defaults: true }),
  ) as unknown as { platform: { audit: { v1: { AuditService: grpc.ServiceClientConstructor } } } };
  client = new loaded.platform.audit.v1.AuditService(
    `127.0.0.1:${port}`,
    grpc.credentials.createInsecure(),
  );
}, 60_000);

afterAll(async () => {
  client?.close();
  await producer?.disconnect();
  await publisher?.stop();
  await identityDb?.close();
  await audit?.stop();
  await owner?.end();
});

describe('audit service', () => {
  it('passes the RLS audit', async () => {
    expect(await findRowLevelSecurityViolations(auditOwnerUrl)).toEqual([]);
  });

  it('records an identity event relayed through the outbox, for its tenant only', async () => {
    for (const tenantId of [A, B]) {
      await runWithTenantContext(ctx(tenantId), () =>
        identityDb.withTenantTransaction((tx) =>
          addToOutbox(
            tx,
            createEvent({
              eventType: 'identity.tenant_access.bootstrapped',
              schemaVersion: 1,
              payload: { ownerUserId: randomUUID(), roleKeys: ['owner', 'admin', 'employee'] },
            }),
          ),
        ),
      );
    }
    const [a] = await waitFor(A, 1);
    const [b] = await waitFor(B, 1);
    expect(a).toMatchObject({ seq: '1', eventType: 'identity.tenant_access.bootstrapped' });
    expect(b).toMatchObject({ seq: '1', eventType: 'identity.tenant_access.bootstrapped' });
    expect(a?.eventId).not.toBe(b?.eventId);
    expect((await list(A)).events.map((e) => e.eventId)).not.toContain(b?.eventId);
    expect(JSON.parse(a?.payloadJson ?? '{}')).toMatchObject({
      roleKeys: ['owner', 'admin', 'employee'],
    });
  }, 60_000);

  it('ignores a redelivered event and redacts secrets in payloads', async () => {
    const first = await publish(A, 'documents.document.available', {
      documentId: randomUUID(),
      accessToken: 'should-never-be-stored',
    });
    await waitFor(A, 2);
    await sendRaw(first);
    await publish(A, 'documents.document.deleted', { documentId: randomUUID() });
    const events = await waitFor(A, 3);
    expect(events.map((e) => e.seq)).toEqual(['3', '2', '1']);
    expect(events.filter((e) => e.eventId === first.eventId)).toHaveLength(1);
    const stored = events.find((e) => e.eventId === first.eventId);
    expect(stored?.payloadJson).not.toContain('should-never-be-stored');
    expect(JSON.parse(stored?.payloadJson ?? '{}')).toMatchObject({ accessToken: '[REDACTED]' });
  }, 60_000);

  it('skips an event already recorded, for example by an earlier consumer group', async () => {
    const before = (await list(A)).events.length;
    const [latest] = (await list(A)).events;
    const db = new Database({
      connectionString: required('TEST_AUDIT_DB_APP_URL'),
      cellId: CELL,
      applicationName: 'audit-it-replay',
    });
    try {
      const replay = runWithTenantContext(ctx(A), () =>
        createEvent({ eventType: 'documents.document.deleted', schemaVersion: 1, payload: {} }),
      );
      const event = { ...replay, eventId: latest?.eventId ?? '' };
      await runWithTenantContext(ctx(A), () =>
        db.withTenantTransaction((tx) => audit.service.record(event, tx)),
      );
    } finally {
      await db.close();
    }
    expect((await list(A)).events).toHaveLength(before);
  });

  it('pages newest first, filters, and binds cursors to tenant and filter', async () => {
    for (let i = 0; i < 4; i += 1) {
      await publish(A, 'documents.document.download_issued', { documentId: randomUUID() });
    }
    await waitFor(A, 7);
    const page1 = await list(A, { pageSize: 3, eventTypePrefix: 'documents.' });
    const page2 = await list(A, {
      pageSize: 3,
      eventTypePrefix: 'documents.',
      pageToken: page1.next,
    });
    expect(page1.events.map((e) => e.seq)).toEqual(['7', '6', '5']);
    expect(page2.events.map((e) => e.seq)).toEqual(['4', '3', '2']);
    expect(page2.next).toBe('');
    expect((await list(A, { eventTypePrefix: 'identity.' })).events).toHaveLength(1);
    await expect(
      list(B, { pageSize: 3, eventTypePrefix: 'documents.', pageToken: page1.next }),
    ).rejects.toMatchObject({
      code: grpc.status.INVALID_ARGUMENT,
    });
    await expect(list(A, { pageSize: 3, pageToken: page1.next })).rejects.toMatchObject({
      code: grpc.status.INVALID_ARGUMENT,
    });
    await expect(list(A, { eventTypePrefix: "x' OR 1=1" })).rejects.toMatchObject({
      code: grpc.status.INVALID_ARGUMENT,
    });
  }, 60_000);

  it('verifies an intact chain', async () => {
    expect(await call('verifyAuditChain', A, {})).toMatchObject({
      valid: true,
      checkedCount: '7',
      firstInvalidSeq: '0',
    });
    expect(await call('verifyAuditChain', B, {})).toMatchObject({ valid: true, checkedCount: '1' });
  });

  it('refuses updates and deletes, for the runtime role and the owner alike', async () => {
    const app = new pg.Client({ connectionString: required('TEST_AUDIT_DB_APP_URL') });
    await app.connect();
    try {
      await app.query('BEGIN');
      await app.query(`SELECT set_config('app.tenant_id', $1, true)`, [A]);
      await expect(app.query(`UPDATE audit_events SET actor_id = 'x'`)).rejects.toThrow(
        /permission denied/,
      );
      await app.query('ROLLBACK');
      await expect(app.query('TRUNCATE audit_events')).rejects.toThrow(/permission denied/);
    } finally {
      await app.end();
    }
    await expect(asOwner(A, `UPDATE audit_events SET actor_id = 'x'`)).rejects.toThrow(
      /append-only/,
    );
    await expect(asOwner(A, 'DELETE FROM audit_events')).rejects.toThrow(/append-only/);
  });

  it('detects rows altered or removed behind its back', async () => {
    // Simulates someone with database-owner access bypassing the trigger.
    await owner.query('ALTER TABLE audit_events DISABLE TRIGGER audit_events_append_only');
    try {
      await asOwner(A, `UPDATE audit_events SET payload = '{"documentId":"forged"}' WHERE seq = 4`);
      expect(await call('verifyAuditChain', A, {})).toMatchObject({
        valid: false,
        firstInvalidSeq: '4',
      });
      await asOwner(B, 'DELETE FROM audit_events WHERE seq = 1');
      expect(await call('verifyAuditChain', B, {})).toMatchObject({
        valid: false,
        firstInvalidSeq: '1',
      });
    } finally {
      await owner.query('ALTER TABLE audit_events ENABLE TRIGGER audit_events_append_only');
    }
  });
});
