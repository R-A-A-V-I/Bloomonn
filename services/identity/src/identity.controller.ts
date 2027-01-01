import { Controller, Inject } from '@nestjs/common';
import {
  IdentityServiceControllerMethods,
  type AcceptInvitationRequest,
  type AcceptInvitationResponse,
  type CreateInvitationRequest,
  type CreateInvitationResponse,
  type IdentityServiceController,
  type ListUserTenantsRequest,
  type ListUserTenantsResponse,
  type ResolvePrincipalRequest,
  type ResolvePrincipalResponse,
} from '@bloomonn/contracts/gen/platform/identity/v1/identity';
import { IdentityService } from './identity.service.js';

/** Handlers that run without tenant context: the switcher lists tenants across the person's memberships. */
export const CONTEXT_FREE_METHODS = ['listUserTenants'] as const;

@Controller()
@IdentityServiceControllerMethods()
export class IdentityController implements IdentityServiceController {
  constructor(@Inject(IdentityService) private readonly identity: IdentityService) {}

  async resolvePrincipal(request: ResolvePrincipalRequest): Promise<ResolvePrincipalResponse> {
    const principal = await this.identity.resolvePrincipal(request.cookieHeader);
    return {
      user: { userId: principal.user.id, email: principal.user.email, name: principal.user.name },
      session: {
        sessionId: principal.session.id,
        expiresAt: principal.session.expiresAt.toISOString(),
        amr: principal.session.amr,
        mfaSatisfied: principal.session.mfa,
      },
      roleKeys: principal.roleKeys,
      grants: principal.grants.map((g) => ({ permission: g.permission, scope: g.scope })),
      stepUpRequired: principal.stepUpRequired,
    };
  }

  async listUserTenants(request: ListUserTenantsRequest): Promise<ListUserTenantsResponse> {
    const tenants = await this.identity.listUserTenants(request.cookieHeader);
    return { tenants: tenants.map((t) => ({ tenantId: t.tenant_id, status: t.status })) };
  }

  async createInvitation(request: CreateInvitationRequest): Promise<CreateInvitationResponse> {
    const result = await this.identity.createInvitation({
      cookieHeader: request.cookieHeader,
      email: request.email,
      roleKeys: request.roleKeys,
      organisationName: request.organisationName,
      acceptUrl: request.acceptUrl,
    });
    return { invitationId: result.invitationId, expiresAt: result.expiresAt.toISOString() };
  }

  async acceptInvitation(request: AcceptInvitationRequest): Promise<AcceptInvitationResponse> {
    return this.identity.acceptInvitation(request.cookieHeader, request.token);
  }
}
