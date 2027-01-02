import type { ChannelCredentials } from '@grpc/grpc-js';
import { GrpcUpstream } from '@bloomonn/grpc';

/** The identity calls provisioning makes. Both run in the new tenant's context. */
export interface IdentityProvisioning {
  provisionAccess(ownerEmail: string, ownerName: string): Promise<{ ownerUserId: string }>;
  sendWelcome(ownerUserId: string, organisationName: string, signInUrl: string): Promise<void>;
}

export class IdentityProvisioningClient implements IdentityProvisioning {
  private readonly upstream: GrpcUpstream;

  constructor(address: string, credentials: ChannelCredentials) {
    this.upstream = new GrpcUpstream(
      '@bloomonn/contracts/proto/platform/identity/v1/identity.proto',
      'platform.identity.v1.IdentityService',
      address,
      credentials,
    );
  }

  provisionAccess(ownerEmail: string, ownerName: string): Promise<{ ownerUserId: string }> {
    // Idempotent on the identity side, so a retry is safe.
    return this.upstream.unary('provisionTenantAccess', { ownerEmail, ownerName }, { retries: 2 });
  }

  async sendWelcome(
    ownerUserId: string,
    organisationName: string,
    signInUrl: string,
  ): Promise<void> {
    await this.upstream.unary(
      'sendOwnerWelcome',
      { ownerUserId, organisationName, signInUrl },
      { deadlineMs: 15_000 },
    );
  }

  close(): void {
    this.upstream.close();
  }
}
