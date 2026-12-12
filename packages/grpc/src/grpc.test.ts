import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as grpc from '@grpc/grpc-js';
import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { firstValueFrom, of, throwError, Observable } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { AppError } from '@bloomonn/contracts';
import { getTenantContext, runWithTenantContext } from '@bloomonn/tenant-context';
import {
  callService,
  contextToMetadata,
  createClientCredentials,
  createServerCredentials,
  fromGrpcError,
  metadataToContext,
  TenantContextInterceptor,
  toRpcException,
} from './index.js';

const A = '0b6c1f6e-5d1a-4c7e-9a43-6f1d2b9e7c11';
const ctx = {
  tenantId: A,
  cellId: 'cell-1',
  actor: { type: 'user' as const, id: 'user-1' },
  correlationId: 'corr-12345678',
};

describe('metadata', () => {
  it('round-trips tenant context', () => {
    const metadata = runWithTenantContext(ctx, () => contextToMetadata());
    expect(metadataToContext(metadata)).toEqual(ctx);
  });

  it('rejects missing, malformed or duplicated keys', () => {
    expect(() => metadataToContext(new grpc.Metadata())).toThrow();
    const metadata = runWithTenantContext(ctx, () => contextToMetadata());
    metadata.add('x-tenant-id', '7e2d9c4a-1b3f-4e8d-8c5a-2f6b9d1e3a44');
    expect(() => metadataToContext(metadata)).toThrow();
    const badActor = runWithTenantContext(ctx, () => contextToMetadata());
    badActor.set('x-actor', 'nobody');
    expect(() => metadataToContext(badActor)).toThrow();
  });
});

describe('error mapping', () => {
  it('keeps safe messages and field violations across the boundary', () => {
    const exception = toRpcException(
      new AppError('INVALID_ARGUMENT', 'Check the fields', {
        fieldViolations: [{ field: 'email', reason: 'required', description: 'Required.' }],
      }),
    );
    const payload = exception.getError() as {
      code: number;
      message: string;
      metadata: grpc.Metadata;
    };
    expect(payload.code).toBe(grpc.status.INVALID_ARGUMENT);
    const back = fromGrpcError({
      code: payload.code,
      details: payload.message,
      metadata: payload.metadata,
    });
    expect(back.code).toBe('INVALID_ARGUMENT');
    expect(back.fieldViolations).toHaveLength(1);
  });

  it('hides internal error details', () => {
    const payload = toRpcException(new Error('SELECT * FROM salaries')).getError() as {
      message: string;
    };
    expect(payload.message).toBe('Something went wrong');
  });

  it('maps unknown remote errors by status', () => {
    expect(fromGrpcError({ code: grpc.status.NOT_FOUND, details: 'missing' }).code).toBe(
      'NOT_FOUND',
    );
    expect(fromGrpcError({ code: 999 }).code).toBe('INTERNAL');
  });
});

describe('TenantContextInterceptor', () => {
  const executionContext = (metadata: unknown, handlerName = 'getTenant'): ExecutionContext =>
    ({
      getType: () => 'rpc',
      getHandler: () => ({ name: handlerName }),
      switchToRpc: () => ({ getContext: () => metadata }),
    }) as unknown as ExecutionContext;
  const handler = (fn: () => unknown): CallHandler => ({
    handle: () =>
      new Observable((s) => {
        s.next(fn());
        s.complete();
      }),
  });

  it('runs the handler inside the caller tenant context', async () => {
    const metadata = runWithTenantContext(ctx, () => contextToMetadata());
    const result = await firstValueFrom(
      new TenantContextInterceptor().intercept(
        executionContext(metadata),
        handler(() => getTenantContext().tenantId),
      ),
    );
    expect(result).toBe(A);
  });

  it('rejects calls without tenant context', async () => {
    await expect(
      firstValueFrom(
        new TenantContextInterceptor().intercept(
          executionContext(new grpc.Metadata()),
          handler(() => 1),
        ),
      ),
    ).rejects.toBeInstanceOf(RpcException);
  });

  it('allows listed context-free methods', async () => {
    const interceptor = new TenantContextInterceptor({
      contextFreeMethods: ['resolveTenantByHost'],
    });
    const result = await firstValueFrom(
      interceptor.intercept(
        executionContext(new grpc.Metadata(), 'resolveTenantByHost'),
        handler(() => 'ok'),
      ),
    );
    expect(result).toBe('ok');
  });

  it('converts handler errors into safe gRPC errors', async () => {
    const metadata = runWithTenantContext(ctx, () => contextToMetadata());
    const failing: CallHandler = {
      handle: () => throwError(() => new AppError('NOT_FOUND', 'No such employee')),
    };
    const error = await firstValueFrom(
      new TenantContextInterceptor().intercept(executionContext(metadata), failing),
    ).catch((e: unknown) => e);
    expect((error as RpcException).getError()).toMatchObject({ code: grpc.status.NOT_FOUND });
  });
});

describe('callService', () => {
  it('attaches tenant context to outgoing calls', async () => {
    const seen = await runWithTenantContext(ctx, () =>
      callService((metadata) => of(metadata.get('x-tenant-id')[0]), { deadlineMs: 1000 }),
    );
    expect(seen).toBe(A);
  });

  it('fails with DEADLINE_EXCEEDED when the service is too slow', async () => {
    await expect(
      runWithTenantContext(ctx, () =>
        callService(() => new Observable<never>(), { deadlineMs: 20 }),
      ),
    ).rejects.toMatchObject({ code: 'DEADLINE_EXCEEDED' });
  });

  it('retries UNAVAILABLE only, and only as many times as allowed', async () => {
    let attempts = 0;
    const flaky = () =>
      new Observable<string>((subscriber) => {
        attempts += 1;
        if (attempts < 3) subscriber.error({ code: grpc.status.UNAVAILABLE });
        else {
          subscriber.next('ok');
          subscriber.complete();
        }
      });
    expect(
      await runWithTenantContext(ctx, () =>
        callService(flaky, { deadlineMs: 2000, idempotentRetries: 2 }),
      ),
    ).toBe('ok');

    let denied = 0;
    const forbidden = () =>
      new Observable<string>((subscriber) => {
        denied += 1;
        subscriber.error({ code: grpc.status.PERMISSION_DENIED, details: 'no' });
      });
    await expect(
      runWithTenantContext(ctx, () =>
        callService(forbidden, { deadlineMs: 2000, idempotentRetries: 3 }),
      ),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(denied).toBe(1);
  });

  it('requires a deadline', async () => {
    await expect(
      runWithTenantContext(ctx, () => callService(() => of(1), { deadlineMs: 0 })),
    ).rejects.toThrow();
  });
});

describe('mutual TLS', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bloomonn-mtls-'));
  const openssl = (...args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });
  openssl(
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '1',
    '-subj',
    '/CN=test-ca',
    '-keyout',
    'ca.key',
    '-out',
    'ca.crt',
  );
  for (const name of ['server', 'client']) {
    openssl(
      'req',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-subj',
      `/CN=${name === 'server' ? 'localhost' : 'client'}`,
      '-keyout',
      `${name}.key`,
      '-out',
      `${name}.csr`,
    );
    execFileSync('sh', ['-c', `printf 'subjectAltName=DNS:localhost\\n' > ${name}.ext`], {
      cwd: dir,
    });
    openssl(
      'x509',
      '-req',
      '-in',
      `${name}.csr`,
      '-CA',
      'ca.crt',
      '-CAkey',
      'ca.key',
      '-CAcreateserial',
      '-days',
      '1',
      '-extfile',
      `${name}.ext`,
      '-out',
      `${name}.crt`,
    );
  }
  const files = (name: string) => ({
    caPath: join(dir, 'ca.crt'),
    certPath: join(dir, `${name}.crt`),
    keyPath: join(dir, `${name}.key`),
  });

  const definition = {
    ping: {
      path: '/test.Ping/Ping',
      requestStream: false,
      responseStream: false,
      requestSerialize: (value: string) => Buffer.from(value),
      requestDeserialize: (value: Buffer) => value.toString(),
      responseSerialize: (value: string) => Buffer.from(value),
      responseDeserialize: (value: Buffer) => value.toString(),
    },
  } satisfies grpc.ServiceDefinition;
  const Client = grpc.makeGenericClientConstructor(definition, 'Ping');

  const ping = (client: grpc.Client) =>
    new Promise<string>((resolve, reject) => {
      (
        client as unknown as {
          ping: (r: string, o: grpc.CallOptions, cb: (e: Error | null, v?: string) => void) => void;
        }
      ).ping('hello', { deadline: Date.now() + 3000 }, (error, value) =>
        error ? reject(error) : resolve(value ?? ''),
      );
    });

  it('accepts clients with a CA-signed certificate and refuses clients without one', async () => {
    const server = new grpc.Server();
    server.addService(definition, {
      ping: (call: grpc.ServerUnaryCall<string, string>, cb: grpc.sendUnaryData<string>) =>
        cb(null, `pong:${call.request}`),
    });
    const serverCredentials = await createServerCredentials(files('server'));
    const port = await new Promise<number>((resolve, reject) =>
      server.bindAsync('localhost:0', serverCredentials, (error, p) =>
        error ? reject(error) : resolve(p),
      ),
    );
    try {
      const trusted = new Client(
        `localhost:${port}`,
        await createClientCredentials(files('client')),
      );
      expect(await ping(trusted)).toBe('pong:hello');
      trusted.close();

      const { readFileSync } = await import('node:fs');
      const noClientCert = new Client(
        `localhost:${port}`,
        grpc.credentials.createSsl(readFileSync(join(dir, 'ca.crt'))),
      );
      await expect(ping(noClientCert)).rejects.toBeDefined();
      noClientCert.close();
    } finally {
      server.forceShutdown();
    }
  });

  it('refuses insecure credentials unless explicitly allowed outside production', async () => {
    await expect(createServerCredentials(undefined)).rejects.toThrow();
    await expect(
      createClientCredentials(undefined, { insecureLocalDevelopment: true }),
    ).resolves.toBeDefined();
    const previous = process.env['NODE_ENV'];
    process.env['NODE_ENV'] = 'production';
    try {
      await expect(
        createServerCredentials(undefined, { insecureLocalDevelopment: true }),
      ).rejects.toThrow(/production/);
    } finally {
      process.env['NODE_ENV'] = previous;
    }
  });
});
