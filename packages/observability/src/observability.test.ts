import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { runWithTenantContext } from '@bloomonn/tenant-context';
import { createLogger, redact, REDACTED, startTelemetry } from './index.js';

const A = '0b6c1f6e-5d1a-4c7e-9a43-6f1d2b9e7c11';

function capture() {
  const lines: Record<string, unknown>[] = [];
  const destination = new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(JSON.parse(chunk.toString()) as Record<string, unknown>);
      done();
    },
  });
  return { lines, destination };
}

describe('redact', () => {
  it('replaces sensitive values at any depth and in any key style', () => {
    const input = {
      employee: {
        name: 'Asha',
        date_of_birth: '1990-01-01',
        bankAccount: '1234567890',
        nested: [{ PAN: 'ABCDE1234F', role: 'engineer' }],
      },
      headers: { Authorization: 'Bearer abc', 'set-cookie': 'sid=1' },
      salary: { amountMinor: 1 },
    };
    expect(redact(input)).toEqual({
      employee: {
        name: 'Asha',
        date_of_birth: REDACTED,
        bankAccount: REDACTED,
        nested: [{ PAN: REDACTED, role: 'engineer' }],
      },
      headers: { Authorization: REDACTED, 'set-cookie': REDACTED },
      salary: REDACTED,
    });
  });

  it('handles cycles, buffers and errors without leaking stacks', () => {
    const a: Record<string, unknown> = { name: 'x' };
    a['self'] = a;
    expect(redact(a)).toEqual({ name: 'x', self: '[Circular]' });
    expect(redact({ file: Buffer.from('payslip') })).toEqual({ file: '[Buffer 7 bytes]' });
    expect(redact(new Error('boom'))).toEqual({ name: 'Error', message: 'boom' });
  });

  it('does not modify the original object', () => {
    const input = { password: 'p' };
    redact(input);
    expect(input.password).toBe('p');
  });
});

describe('logger', () => {
  it('adds tenant and correlation IDs and redacts logged objects', () => {
    const { lines, destination } = capture();
    const logger = createLogger({ service: 'test', destination });
    runWithTenantContext(
      {
        tenantId: A,
        cellId: 'cell-1',
        actor: { type: 'user', id: 'u-1' },
        correlationId: 'corr-12345678',
      },
      () => logger.info({ employeeId: 'e-1', password: 'hunter2', salary: 100 }, 'updated'),
    );
    logger.info('outside');
    expect(lines[0]).toMatchObject({
      service: 'test',
      level: 'info',
      message: 'updated',
      tenantId: A,
      correlationId: 'corr-12345678',
      employeeId: 'e-1',
      password: REDACTED,
      salary: REDACTED,
    });
    expect(lines[0]).not.toHaveProperty('actor');
    expect(lines[1]).not.toHaveProperty('tenantId');
    expect(JSON.stringify(lines)).not.toContain('hunter2');
  });
});

describe('telemetry', () => {
  it('starts and shuts down cleanly', async () => {
    const sdk = startTelemetry({
      serviceName: 'test',
      serviceVersion: '0.0.0',
      endpoint: 'http://127.0.0.1:4317',
    });
    await expect(sdk.shutdown()).resolves.toBeUndefined();
  });
});
