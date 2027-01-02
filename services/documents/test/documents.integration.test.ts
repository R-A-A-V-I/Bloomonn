/**
 * Runs the real documents service against PostgreSQL, the local S3-compatible store (RustFS) and
 * the real tenancy service over gRPC, with two tenants. The malware scanner is a local stand-in
 * that speaks clamd's protocol and flags the EICAR test string, because the sandbox cannot
 * download ClamAV signatures; the clamd client itself is covered by unit tests.
 *
 * Needs the local stack and:
 *   TEST_DOCUMENTS_DB_OWNER_URL / TEST_DOCUMENTS_DB_APP_URL   documents database
 *   TEST_DB_OWNER_URL / TEST_DB_APP_URL                       tenancy database
 *   TEST_OBJECT_STORAGE_ENDPOINT, TEST_OBJECT_STORAGE_ACCESS_KEY, TEST_OBJECT_STORAGE_SECRET_KEY
 */
import 'reflect-metadata';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Database, findRowLevelSecurityViolations, Migrator, sql } from '@bloomonn/db';
import { contextToMetadata } from '@bloomonn/grpc';
import { createLogger } from '@bloomonn/observability';
import { loadConfig, type GrpcService } from '@bloomonn/service-kit';
import { runWithTenantContext } from '@bloomonn/tenant-context';
import { tenancyEnvSchema } from '@bloomonn/tenancy-billing/dist/config.js';
import { createTenancyService } from '@bloomonn/tenancy-billing/dist/server.js';
import { documentsEnvSchema } from '../src/config.js';
import { createDocumentsService, type DocumentsRuntime } from '../src/server.js';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be set for integration tests`);
  return value;
}

const here = dirname(fileURLToPath(import.meta.url));
const suffix = randomBytes(4).toString('hex');
const CELL = 'cell-test';
const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
const PDF = Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\ntrailer << >>\n%%EOF\n');
const logger = createLogger({
  service: 'test',
  level: process.env['TEST_LOG_LEVEL'] === 'debug' ? 'debug' : 'fatal',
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

/** Local stand-in for clamd: INSTREAM protocol, flags files containing the EICAR string. */
function startFakeClamd(port: number): Promise<Server> {
  return new Promise((resolve) => {
    const server = createServer((socket) => {
      let buffer = Buffer.alloc(0);
      socket.on('data', (data: Buffer) => {
        buffer = Buffer.concat([buffer, data]);
        let offset = 10; // "zINSTREAM\0"
        const parts: Buffer[] = [];
        while (buffer.length >= offset + 4) {
          const size = buffer.readUInt32BE(offset);
          if (size === 0) {
            const infected = Buffer.concat(parts).includes(EICAR);
            socket.end(infected ? 'stream: Eicar-Test-Signature FOUND\0' : 'stream: OK\0');
            return;
          }
          if (buffer.length < offset + 4 + size) return;
          parts.push(buffer.subarray(offset + 4, offset + 4 + size));
          offset += 4 + size;
        }
      });
    });
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

const tenancyOwner = new pg.Client({ connectionString: required('TEST_DB_OWNER_URL') });
let tenancy: GrpcService;
let documentsRuntime: DocumentsRuntime;
let clamd: Server;
let client: grpc.Client;
let appDb: Database;
const tenants = { a: '', b: '' };

type Reply = Record<string, unknown>;
function call(method: string, tenantId: string, request: object): Promise<Reply> {
  return runWithTenantContext(
    {
      tenantId,
      cellId: CELL,
      actor: { type: 'user', id: randomUUID() },
      correlationId: `corr-${suffix}-${randomBytes(3).toString('hex')}`,
    },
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

async function upload(reply: Reply, body: Buffer): Promise<number> {
  const response = await fetch(String(reply['uploadUrl']), {
    method: 'PUT',
    headers: reply['uploadHeaders'] as Record<string, string>,
    body,
  });
  return response.status;
}

beforeAll(async () => {
  await tenancyOwner.connect();
  const insert = async (slug: string) => {
    const result = await tenancyOwner.query<{ tenant_id: string }>(
      `INSERT INTO tenants (slug, display_name, status, cell_id, default_data_region)
       VALUES ($1, $1, 'active', $2, 'ap-south-1') RETURNING tenant_id`,
      [slug, CELL],
    );
    return result.rows[0]?.tenant_id ?? '';
  };
  await new Migrator({
    connectionString: required('TEST_DB_OWNER_URL'),
    directory: join(here, '..', '..', 'tenancy-billing', 'migrations'),
  }).up();
  tenants.a = await insert(`docs-a-${suffix}`);
  tenants.b = await insert(`docs-b-${suffix}`);

  const tenancyPort = await freePort();
  tenancy = await createTenancyService(
    loadConfig(tenancyEnvSchema, {
      NODE_ENV: 'test',
      CELL_ID: CELL,
      DATABASE_URL: required('TEST_DB_APP_URL'),
      GRPC_INSECURE_LOCAL: 'true',
      PLATFORM_BASE_DOMAIN: 'bloomonn.test',
      PUBLIC_SCHEME: 'http',
      KAFKA_BROKERS: required('TEST_KAFKA_BROKERS'),
      IDENTITY_GRPC_ADDRESS: '127.0.0.1:1',
      EMAIL_FROM: 'Bloomonn <no-reply@example.test>',
      BILLING_ISSUER_NAME: 'Test Issuer',
      BILLING_ISSUER_ADDRESS: '1 Test Street',
    }),
    logger,
    // Only the registry is needed here, so provisioning and billing stay idle.
    { url: `127.0.0.1:${tenancyPort}`, workers: false },
  );
  await tenancy.start();

  const ownerUrl = required('TEST_DOCUMENTS_DB_OWNER_URL');
  await new Migrator({
    connectionString: ownerUrl,
    directory: join(here, '..', 'migrations'),
  }).up();
  const clamdPort = await freePort();
  clamd = await startFakeClamd(clamdPort);
  const endpoint = required('TEST_OBJECT_STORAGE_ENDPOINT');
  const config = loadConfig(documentsEnvSchema, {
    NODE_ENV: 'test',
    CELL_ID: CELL,
    DATABASE_URL: required('TEST_DOCUMENTS_DB_APP_URL'),
    GRPC_INSECURE_LOCAL: 'true',
    KAFKA_BROKERS: required('TEST_KAFKA_BROKERS'),
    TENANCY_GRPC_ADDRESS: `127.0.0.1:${tenancyPort}`,
    GENERAL_STORAGE_ENDPOINT: endpoint,
    GENERAL_STORAGE_REGION: 'us-east-1',
    GENERAL_STORAGE_BUCKET: 'local-general',
    GENERAL_STORAGE_ACCESS_KEY_ID: required('TEST_OBJECT_STORAGE_ACCESS_KEY'),
    GENERAL_STORAGE_SECRET_ACCESS_KEY: required('TEST_OBJECT_STORAGE_SECRET_KEY'),
    SENSITIVE_STORAGE: JSON.stringify({
      'ap-south-1': { bucket: 'local-sensitive-ap-south-1', endpoint },
    }),
    SENSITIVE_STORAGE_ACCESS_KEY_ID: required('TEST_OBJECT_STORAGE_ACCESS_KEY'),
    SENSITIVE_STORAGE_SECRET_ACCESS_KEY: required('TEST_OBJECT_STORAGE_SECRET_KEY'),
    STORAGE_FORCE_PATH_STYLE: 'true',
    CLAMD_ADDRESS: `127.0.0.1:${clamdPort}`,
    MAX_UPLOAD_BYTES: '1048576',
  });
  const grpcPort = await freePort();
  documentsRuntime = await createDocumentsService(config, logger, {
    grpcUrl: `127.0.0.1:${grpcPort}`,
  });
  await documentsRuntime.start();
  appDb = new Database({
    connectionString: config.DATABASE_URL,
    cellId: CELL,
    applicationName: 'docs-test',
  });

  const proto = fileURLToPath(
    import.meta.resolve('@bloomonn/contracts/proto/platform/documents/v1/documents.proto'),
  );
  const loaded = grpc.loadPackageDefinition(
    protoLoader.loadSync(proto, { longs: String, enums: String, defaults: true }),
  ) as unknown as {
    platform: { documents: { v1: { DocumentsService: grpc.ServiceClientConstructor } } };
  };
  client = new loaded.platform.documents.v1.DocumentsService(
    `127.0.0.1:${grpcPort}`,
    grpc.credentials.createInsecure(),
  );
}, 30_000);

afterAll(async () => {
  client?.close();
  await documentsRuntime?.stop();
  await tenancy?.shutdown();
  await new Promise<void>((resolve) => (clamd ? clamd.close(() => resolve()) : resolve()));
  await appDb?.close();
  await tenancyOwner.query('DELETE FROM tenants WHERE tenant_id = ANY($1::uuid[])', [
    [tenants.a, tenants.b],
  ]);
  await tenancyOwner.end();
});

const newPdf = (tenantId: string, classification = 'CLASSIFICATION_SENSITIVE', size = PDF.length) =>
  call('createUpload', tenantId, {
    fileName: 'Offer letter.pdf',
    contentType: 'application/pdf',
    sizeBytes: String(size),
    classification,
    ownerSubjectId: randomUUID(),
  });

let documentId = '';

describe('upload, scan and download', () => {
  it('stores a sensitive file in the tenant data region, under a tenant-prefixed key', async () => {
    const created = await newPdf(tenants.a);
    const document = created['document'] as Record<string, string>;
    documentId = document['documentId'] ?? '';
    expect(document).toMatchObject({
      status: 'DOCUMENT_STATUS_PENDING_UPLOAD',
      dataRegion: 'ap-south-1',
      classification: 'CLASSIFICATION_SENSITIVE',
    });
    const url = new URL(String(created['uploadUrl']));
    expect(url.pathname).toBe(
      `/local-sensitive-ap-south-1/tenants/${tenants.a}/documents/${documentId}`,
    );
    expect(url.pathname).not.toContain('Offer');
    expect(await upload(created, PDF)).toBe(200);
  });

  it('refuses downloads until the file is scanned', async () => {
    await expect(call('createDownloadUrl', tenants.a, { documentId })).rejects.toMatchObject({
      code: grpc.status.FAILED_PRECONDITION,
    });
  });

  it('verifies and scans the file, then makes it available', async () => {
    const completed = await call('completeUpload', tenants.a, { documentId });
    expect((completed['document'] as Record<string, string>)['status']).toBe(
      'DOCUMENT_STATUS_AVAILABLE',
    );
  });

  it('issues a short-lived download URL that forces an attachment', async () => {
    const reply = await call('createDownloadUrl', tenants.a, { documentId });
    const url = new URL(String(reply['downloadUrl']));
    expect(url.searchParams.get('X-Amz-Expires')).toBe('60');
    const response = await fetch(url);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toContain('attachment');
    expect(Buffer.from(await response.arrayBuffer()).equals(PDF)).toBe(true);
  });

  it('hides tenant A documents from tenant B entirely', async () => {
    for (const method of ['getDocument', 'createDownloadUrl', 'completeUpload', 'deleteDocument']) {
      await expect(call(method, tenants.b, { documentId }), method).rejects.toMatchObject({
        code: grpc.status.NOT_FOUND,
      });
    }
  });

  it('rejects and deletes an infected file', async () => {
    const body = Buffer.from(`%PDF-1.7\n${EICAR}\n`);
    const created = await newPdf(tenants.a, 'CLASSIFICATION_SENSITIVE', body.length);
    expect(await upload(created, body)).toBe(200);
    const id = (created['document'] as Record<string, string>)['documentId'];
    const completed = await call('completeUpload', tenants.a, { documentId: id });
    expect((completed['document'] as Record<string, string>)['status']).toBe(
      'DOCUMENT_STATUS_REJECTED',
    );
    const url = new URL(String(created['uploadUrl']));
    const gone = await fetch(`${url.origin}${url.pathname}`);
    expect(gone.status).toBeGreaterThanOrEqual(400);
  });

  it('rejects a file whose bytes do not match its declared type', async () => {
    const body = Buffer.from('MZ\x90\x00 pretending to be a PDF');
    const created = await newPdf(tenants.a, 'CLASSIFICATION_GENERAL', body.length);
    expect(await upload(created, body)).toBe(200);
    const id = (created['document'] as Record<string, string>)['documentId'];
    const completed = await call('completeUpload', tenants.a, { documentId: id });
    expect((completed['document'] as Record<string, string>)['status']).toBe(
      'DOCUMENT_STATUS_REJECTED',
    );
  });

  it('rejects a file whose size differs from the declared size', async () => {
    const created = await newPdf(tenants.a, 'CLASSIFICATION_GENERAL', PDF.length + 10);
    expect(await upload(created, PDF)).toBe(200);
    const id = (created['document'] as Record<string, string>)['documentId'];
    const completed = await call('completeUpload', tenants.a, { documentId: id });
    expect((completed['document'] as Record<string, string>)['status']).toBe(
      'DOCUMENT_STATUS_REJECTED',
    );
  });

  it('validates the upload request', async () => {
    const bad = [
      {
        fileName: 'run.exe',
        contentType: 'application/x-msdownload',
        sizeBytes: '10',
        classification: 'CLASSIFICATION_GENERAL',
      },
      {
        fileName: 'a.pdf',
        contentType: 'application/pdf',
        sizeBytes: '2000000',
        classification: 'CLASSIFICATION_GENERAL',
      },
      {
        fileName: '../a.pdf',
        contentType: 'application/pdf',
        sizeBytes: '10',
        classification: 'CLASSIFICATION_GENERAL',
      },
      {
        fileName: 'a.pdf',
        contentType: 'application/pdf',
        sizeBytes: '10',
        classification: 'CLASSIFICATION_UNSPECIFIED',
      },
    ];
    for (const request of bad) {
      await expect(
        call('createUpload', tenants.a, request),
        request.fileName,
      ).rejects.toMatchObject({
        code: grpc.status.INVALID_ARGUMENT,
      });
    }
  });

  it('deletes documents and their files', async () => {
    await call('deleteDocument', tenants.a, { documentId });
    await expect(call('getDocument', tenants.a, { documentId })).rejects.toMatchObject({
      code: grpc.status.NOT_FOUND,
    });
  });

  it('records audit events for tenant A only', async () => {
    const row = z.object({ event_type: z.string() });
    const eventsOf = (tenantId: string) =>
      runWithTenantContext(
        {
          tenantId,
          cellId: CELL,
          actor: { type: 'system', id: 'test' },
          correlationId: `corr-${suffix}`,
        },
        () =>
          appDb.withTenantTransaction((tx) =>
            tx.many(row, sql`SELECT envelope->>'eventType' AS event_type FROM outbox_events`),
          ),
      );
    const a = new Set((await eventsOf(tenants.a)).map((e) => e.event_type));
    expect([...a].sort()).toEqual([
      'documents.document.available',
      'documents.document.deleted',
      'documents.document.download_issued',
      'documents.document.rejected',
      'documents.document.upload_started',
    ]);
    expect(await eventsOf(tenants.b)).toEqual([]);
  });

  it('passes the RLS audit', async () => {
    expect(await findRowLevelSecurityViolations(required('TEST_DOCUMENTS_DB_OWNER_URL'))).toEqual(
      [],
    );
  });
});
