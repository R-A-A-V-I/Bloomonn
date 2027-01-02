import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import { CORRELATION_HEADER } from '@bloomonn/contracts';
import { fromGrpcError } from './errors.js';
import { contextToMetadata } from './metadata.js';
import { findTenantContext } from '@bloomonn/tenant-context';

type Unary = (
  request: object,
  metadata: grpc.Metadata,
  options: grpc.CallOptions,
  callback: (error: grpc.ServiceError | null, reply?: unknown) => void,
) => grpc.ClientUnaryCall;

export interface UnaryOptions {
  deadlineMs?: number;
  /** Retries on UNAVAILABLE. Only for reads. */
  retries?: number;
  /** For context-free calls (no tenant yet): the request's correlation ID. */
  correlationId?: string;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A gRPC client for one upstream service. Calls carry the current tenant context when there is
 * one; context-free calls (tenant lookup, the tenant switcher) carry only a correlation ID, and the
 * upstream accepts them only for methods it marks context-free.
 */
export class GrpcUpstream {
  private readonly client: grpc.Client;

  constructor(
    protoSpecifier: string,
    servicePath: string,
    address: string,
    credentials: grpc.ChannelCredentials,
  ) {
    const file = fileURLToPath(import.meta.resolve(protoSpecifier));
    const definition = protoLoader.loadSync(file, {
      // The folder holding `platform/`, so imports between contract files resolve.
      includeDirs: [join(dirname(file), '..', '..', '..')],
      keepCase: false,
      longs: String,
      enums: String,
      defaults: true,
      oneofs: true,
    });
    let node: unknown = grpc.loadPackageDefinition(definition);
    for (const part of servicePath.split('.')) node = (node as Record<string, unknown>)[part];
    const Client = node as grpc.ServiceClientConstructor | undefined;
    if (typeof Client !== 'function') throw new Error(`Unknown gRPC service ${servicePath}`);
    this.client = new Client(address, credentials);
  }

  async unary<T>(method: string, request: object, options: UnaryOptions = {}): Promise<T> {
    const fn = (this.client as unknown as Record<string, Unary | undefined>)[method];
    if (typeof fn !== 'function') throw new Error(`Unknown gRPC method ${method}`);
    const context = findTenantContext();
    const deadlineMs = options.deadlineMs ?? 3_000;
    for (let attempt = 0; ; attempt += 1) {
      const metadata = context ? contextToMetadata() : new grpc.Metadata();
      if (!context) metadata.set(CORRELATION_HEADER, options.correlationId ?? randomUUID());
      try {
        return await new Promise<T>((resolve, reject) => {
          fn.call(
            this.client,
            request,
            metadata,
            { deadline: Date.now() + deadlineMs },
            (error, reply) => (error ? reject(error) : resolve((reply ?? {}) as T)),
          );
        });
      } catch (error) {
        const code = (error as { code?: number }).code;
        if (code === grpc.status.UNAVAILABLE && attempt < (options.retries ?? 0)) {
          await sleep(Math.min(100 * 2 ** attempt, 1_000));
          continue;
        }
        throw fromGrpcError(error);
      }
    }
  }

  close(): void {
    this.client.close();
  }
}
