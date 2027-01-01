import type { GrpcUpstream } from './upstream.js';
import type { PrincipalReply } from './state.js';

/** The identity calls the gateway makes. The browser's Cookie header is passed on unchanged. */
export class IdentityClient {
  constructor(private readonly upstream: GrpcUpstream) {}

  resolvePrincipal(cookieHeader: string): Promise<PrincipalReply> {
    return this.upstream.unary<PrincipalReply>(
      'resolvePrincipal',
      { cookieHeader },
      { retries: 1 },
    );
  }

  listUserTenants(
    cookieHeader: string,
    correlationId: string,
  ): Promise<{ tenants: { tenantId: string; status: string }[] }> {
    return this.upstream.unary('listUserTenants', { cookieHeader }, { retries: 1, correlationId });
  }

  createInvitation(request: {
    cookieHeader: string;
    email: string;
    roleKeys: string[];
    organisationName: string;
    acceptUrl: string;
  }): Promise<{ invitationId: string; expiresAt: string }> {
    return this.upstream.unary('createInvitation', request, { deadlineMs: 10_000 });
  }

  acceptInvitation(request: {
    cookieHeader: string;
    token: string;
  }): Promise<{ roleKeys: string[] }> {
    return this.upstream.unary('acceptInvitation', request);
  }
}
