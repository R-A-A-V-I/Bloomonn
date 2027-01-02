import type { TenantInfo } from './tenants.js';

export interface PrincipalReply {
  user?: { userId: string; email: string; name: string };
  session?: { sessionId: string; expiresAt: string; amr: string[]; mfaSatisfied: boolean };
  roleKeys: string[];
  grants: { permission: string; scope: string }[];
  stepUpRequired: boolean;
}

export interface OperatorReply {
  user?: { userId: string; email: string; name: string };
  session?: { sessionId: string; expiresAt: string; amr: string[]; mfaSatisfied: boolean };
  role: string;
  permissions: string[];
  stepUpRequired: boolean;
}

/** What the edge hooks learn about a request, for the guard and the handlers. */
export interface GatewayState {
  correlationId: string;
  /** Normalised Host, when valid. */
  host?: string;
  /** The request came to the operator console's address. Such a request never has a tenant. */
  console?: boolean;
  tenant?: TenantInfo;
  principal?: PrincipalReply;
  operator?: OperatorReply;
}

declare module 'fastify' {
  interface FastifyRequest {
    gateway: GatewayState;
  }
}
