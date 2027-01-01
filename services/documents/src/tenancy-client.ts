import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import { fileURLToPath } from 'node:url';
import { Observable } from 'rxjs';
import { AppError } from '@bloomonn/contracts';
import { callService } from '@bloomonn/grpc';

const protoFile = fileURLToPath(
  import.meta.resolve('@bloomonn/contracts/proto/platform/tenancy/v1/tenancy.proto'),
);

interface TenantReply {
  tenant?: { tenantId: string; status: string; defaultDataRegion: string };
}

type GetTenant = (
  request: { tenantId: string },
  metadata: grpc.Metadata,
  options: grpc.CallOptions,
  callback: (error: grpc.ServiceError | null, reply?: TenantReply) => void,
) => grpc.ClientUnaryCall;

const CACHE_MS = 60_000;

/**
 * Reads a tenant's default data region from the tenant registry, with a short cache. Entity and
 * branch overrides (ADR-0007) come with legal entities in Phase 3.
 */
export class TenantRegionLookup {
  private readonly client: grpc.Client;
  private readonly cache = new Map<string, { region: string; at: number }>();

  constructor(address: string, credentials: grpc.ChannelCredentials) {
    const definition = protoLoader.loadSync(protoFile, {
      longs: String,
      enums: String,
      defaults: true,
    });
    const loaded = grpc.loadPackageDefinition(definition) as unknown as {
      platform: { tenancy: { v1: { TenantRegistryService: grpc.ServiceClientConstructor } } };
    };
    this.client = new loaded.platform.tenancy.v1.TenantRegistryService(address, credentials);
  }

  async defaultRegion(tenantId: string): Promise<string> {
    const cached = this.cache.get(tenantId);
    if (cached && Date.now() - cached.at < CACHE_MS) return cached.region;
    const getTenant = (this.client as unknown as { getTenant: GetTenant }).getTenant.bind(
      this.client,
    );
    const reply = await callService(
      (metadata) =>
        new Observable<TenantReply>((subscriber) => {
          const call = getTenant(
            { tenantId },
            metadata,
            { deadline: Date.now() + 2_000 },
            (error, value) => {
              if (error) subscriber.error(error);
              else {
                subscriber.next(value ?? {});
                subscriber.complete();
              }
            },
          );
          return () => call.cancel();
        }),
      { deadlineMs: 2_500, idempotentRetries: 2 },
    );
    const tenant = reply.tenant;
    if (!tenant || tenant.status !== 'TENANT_STATUS_ACTIVE') {
      throw new AppError('FAILED_PRECONDITION', 'This organisation is not active');
    }
    this.cache.set(tenantId, { region: tenant.defaultDataRegion, at: Date.now() });
    return tenant.defaultDataRegion;
  }

  close(): void {
    this.client.close();
  }
}
