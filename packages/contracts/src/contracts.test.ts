import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { runWithTenantContext } from '@bloomonn/tenant-context';
import {
  AppError,
  createEvent,
  deadLetterTopicFor,
  normalisePageSize,
  PageCursorCodec,
  parseEventEnvelope,
  toProblemDetails,
  topicFor,
} from './index.js';
import { TenantStatus } from './gen/platform/tenancy/v1/tenancy.js';

const A = '0b6c1f6e-5d1a-4c7e-9a43-6f1d2b9e7c11';
const B = '7e2d9c4a-1b3f-4e8d-8c5a-2f6b9d1e3a44';
const ctx = (tenantId: string) => ({
  tenantId,
  cellId: 'cell-1',
  actor: { type: 'user' as const, id: 'user-1' },
  correlationId: 'corr-12345678',
});

describe('errors', () => {
  it('maps codes to gRPC and HTTP statuses', () => {
    const error = new AppError('NOT_FOUND', 'Employee not found');
    expect(error.grpcStatus).toBe(5);
    expect(error.httpStatus).toBe(404);
  });

  it('never exposes internal error messages', () => {
    const problem = toProblemDetails(new Error('password=hunter2 at db.ts:12'), 'corr-1');
    expect(problem).toMatchObject({
      status: 500,
      code: 'INTERNAL',
      detail: 'Something went wrong',
    });
    expect(JSON.stringify(problem)).not.toContain('hunter2');
  });

  it('includes field violations for invalid input', () => {
    const problem = toProblemDetails(
      new AppError('INVALID_ARGUMENT', 'Check the highlighted fields', {
        fieldViolations: [
          { field: 'email', reason: 'required', description: 'Email is required.' },
        ],
      }),
      'corr-1',
    );
    expect(problem.status).toBe(400);
    expect(problem.fieldViolations).toHaveLength(1);
    expect(problem.type).toBe('https://errors.bloomonn.com/invalid-argument');
  });
});

describe('events', () => {
  it('builds a valid envelope from tenant context', () => {
    const event = runWithTenantContext(ctx(A), () =>
      createEvent({
        eventType: 'tenancy.tenant.activated',
        schemaVersion: 1,
        payload: { tenantRef: A },
      }),
    );
    expect(parseEventEnvelope(event)).toMatchObject({
      tenantId: A,
      cellId: 'cell-1',
      correlationId: 'corr-12345678',
      eventType: 'tenancy.tenant.activated',
    });
  });

  it('refuses to build events outside a tenant context', () => {
    expect(() =>
      createEvent({ eventType: 'tenancy.tenant.activated', schemaVersion: 1, payload: {} }),
    ).toThrow();
  });

  it('rejects malformed envelopes', () => {
    expect(() => parseEventEnvelope({ eventType: 'x' })).toThrow();
    const event = runWithTenantContext(ctx(A), () =>
      createEvent({ eventType: 'tenancy.tenant.activated', schemaVersion: 1, payload: {} }),
    );
    expect(() => parseEventEnvelope({ ...event, tenantId: 'not-a-uuid' })).toThrow();
  });

  it('derives topic names', () => {
    expect(topicFor('tenancy.tenant.activated', 1)).toBe('tenancy.tenant.v1');
    expect(deadLetterTopicFor('tenancy.tenant.v1', 'audit-writer')).toBe(
      'tenancy.tenant.v1.dlq.audit-writer',
    );
    expect(() => topicFor('Tenancy.Tenant', 1)).toThrow();
    expect(() => topicFor('tenancy.tenant.activated', 0)).toThrow();
  });
});

describe('pagination', () => {
  const codec = new PageCursorCodec(randomBytes(32));

  it('round-trips a cursor in the same tenant and list', () => {
    runWithTenantContext(ctx(A), () => {
      const token = codec.encode('employees', { lastId: 'e-42' });
      expect(codec.decode('employees', token)).toEqual({ lastId: 'e-42' });
    });
  });

  it('rejects a cursor from another tenant', () => {
    const token = runWithTenantContext(ctx(A), () => codec.encode('employees', { lastId: 'e-1' }));
    runWithTenantContext(ctx(B), () => {
      expect(() => codec.decode('employees', token)).toThrow(AppError);
    });
  });

  it('rejects a cursor from another list or a tampered cursor', () => {
    runWithTenantContext(ctx(A), () => {
      const token = codec.encode('employees', { lastId: 'e-1' });
      expect(() => codec.decode('payslips', token)).toThrow(AppError);
      const [body, signature] = token.split('.');
      const forged = Buffer.from(
        JSON.stringify({ l: 'employees', t: A, p: { lastId: 'e-999' } }),
      ).toString('base64url');
      expect(() => codec.decode('employees', `${forged}.${signature}`)).toThrow(AppError);
      expect(() => codec.decode('employees', `${body}`)).toThrow(AppError);
    });
  });

  it('clamps page sizes', () => {
    expect(normalisePageSize(undefined)).toBe(25);
    expect(normalisePageSize(0)).toBe(25);
    expect(normalisePageSize(500)).toBe(100);
    expect(() => normalisePageSize(-1)).toThrow(AppError);
  });

  it('requires a strong secret', () => {
    expect(() => new PageCursorCodec(Buffer.from('short'))).toThrow();
  });
});

describe('generated protobuf types', () => {
  it('exposes tenancy enums', () => {
    expect(TenantStatus.TENANT_STATUS_ACTIVE).toBe(2);
  });
});
