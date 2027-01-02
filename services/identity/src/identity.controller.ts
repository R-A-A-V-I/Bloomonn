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
  type ProvisionTenantAccessRequest,
  type ProvisionTenantAccessResponse,
  type ResolveOperatorRequest,
  type ResolveOperatorResponse,
  type ResolvePrincipalRequest,
  type ResolvePrincipalResponse,
  type SendOwnerWelcomeRequest,
  type SendOwnerWelcomeResponse,
} from '@bloomonn/contracts/gen/platform/identity/v1/identity';
import { IdentityService, type AuthenticatedSession } from './identity.service.js';

/**
 * Handlers that run without tenant context: the switcher lists tenants across the person's
 * memberships, and operators belong to no tenant.
 */
export const CONTEXT_FREE_METHODS = ['listUserTenants', 'resolveOperator'] as const;

const userMessage = ({ user }: AuthenticatedSession) => ({
  userId: user.id,
  email: user.email,
  name: user.name,
});
const sessionMessage = ({ session }: AuthenticatedSession) => ({
  sessionId: session.id,
  expiresAt: session.expiresAt.toISOString(),
  amr: session.amr,
  mfaSatisfied: session.mfa,
});

@Controller()
@IdentityServiceControllerMethods()
export class IdentityController implements IdentityServiceController {
  constructor(@Inject(IdentityService) private readonly identity: IdentityService) {}

  async resolvePrincipal(request: ResolvePrincipalRequest): Promise<ResolvePrincipalResponse> {
    const principal = await this.identity.resolvePrincipal(request.cookieHeader);
    return {
      user: userMessage(principal),
      session: sessionMessage(principal),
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

  async resolveOperator(request: ResolveOperatorRequest): Promise<ResolveOperatorResponse> {
    const operator = await this.identity.resolveOperator(request.cookieHeader);
    return {
      user: userMessage(operator),
      session: sessionMessage(operator),
      role: operator.role,
      permissions: [...operator.permissions],
      stepUpRequired: operator.stepUpRequired,
    };
  }

  async provisionTenantAccess(
    request: ProvisionTenantAccessRequest,
  ): Promise<ProvisionTenantAccessResponse> {
    const ownerUserId = await this.identity.provisionTenantAccess(
      request.ownerEmail,
      request.ownerName,
    );
    return { ownerUserId };
  }

  async sendOwnerWelcome(request: SendOwnerWelcomeRequest): Promise<SendOwnerWelcomeResponse> {
    await this.identity.sendOwnerWelcome({
      ownerUserId: request.ownerUserId,
      organisationName: request.organisationName,
      signInUrl: request.signInUrl,
    });
    return {};
  }
}
