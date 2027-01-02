import { Body, Controller, Get, HttpCode, Inject, Post, Query, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { Redis } from 'iovalkey';
import { z } from 'zod';
import { tenantOrigin, type GatewayConfig } from './config.js';
import { Authenticated, Public, RequirePermission, TenantOptional } from './decorators.js';
import type { Entitlements } from './entitlements.js';
import type { IdentityClient } from './identity-client.js';
import { problem } from './problem.js';
import './state.js';
import {
  AUDIT_UPSTREAM,
  GATEWAY_CONFIG,
  IDENTITY_CLIENT,
  ENTITLEMENTS,
  TENANT_DIRECTORY,
  VALKEY,
} from './tokens.js';
import type { TenantDirectory } from './tenants.js';
import type { GrpcUpstream } from '@bloomonn/grpc';
import { parseInput } from './validation.js';

const cookieOf = (request: FastifyRequest): string =>
  typeof request.headers.cookie === 'string' ? request.headers.cookie : '';

function tenantOf(request: FastifyRequest) {
  const tenant = request.gateway.tenant;
  if (!tenant) throw problem('INVALID_ARGUMENT', 'Choose an organisation', 'x-tenant-id');
  return tenant;
}

@Controller()
export class HealthController {
  constructor(@Inject(VALKEY) private readonly valkey: Redis) {}

  @Get('healthz')
  @Public()
  @TenantOptional()
  health() {
    return { status: 'ok' };
  }

  /** Ready when the rate-limit store answers. Upstreams are checked per call. */
  @Get('readyz')
  @Public()
  @TenantOptional()
  async ready() {
    try {
      await this.valkey.ping();
    } catch {
      throw problem('UNAVAILABLE', 'Not ready');
    }
    return { status: 'ready' };
  }
}

@Controller('v1/me')
export class MeController {
  constructor(
    @Inject(IDENTITY_CLIENT) private readonly identity: IdentityClient,
    @Inject(TENANT_DIRECTORY) private readonly tenants: TenantDirectory,
    @Inject(GATEWAY_CONFIG) private readonly config: GatewayConfig,
    @Inject(ENTITLEMENTS) private readonly entitlements: Entitlements,
  ) {}

  /** The signed-in person in this organisation: roles, effective grants, MFA state, modules. */
  @Get()
  @Authenticated()
  async me(@Req() request: FastifyRequest) {
    const tenant = tenantOf(request);
    const principal = request.gateway.principal;
    if (!principal?.user || !principal.session)
      throw problem('UNAUTHENTICATED', 'Sign-in required');
    return {
      user: principal.user,
      session: {
        expiresAt: principal.session.expiresAt,
        mfaSatisfied: principal.session.mfaSatisfied,
        amr: principal.session.amr,
      },
      tenant: { tenantId: tenant.tenantId, slug: tenant.slug, displayName: tenant.displayName },
      roleKeys: principal.roleKeys,
      grants: principal.grants,
      stepUpRequired: principal.stepUpRequired,
      entitlements: await this.entitlements.current(),
    };
  }

  /**
   * Organisations the signed-in person belongs to, for the tenant switcher. Works on any host;
   * identity authenticates the session itself.
   */
  @Get('tenants')
  @Public()
  @TenantOptional()
  async tenantsOfUser(@Req() request: FastifyRequest) {
    const cookie = cookieOf(request);
    if (!cookie) throw problem('UNAUTHENTICATED', 'Sign-in required');
    const { correlationId } = request.gateway;
    const { tenants } = await this.identity.listUserTenants(cookie, correlationId);
    const found = await Promise.all(
      tenants
        .filter((membership) => membership.status === 'active')
        .map((membership) => this.tenants.byId(membership.tenantId, correlationId)),
    );
    return {
      tenants: found
        .filter((tenant) => tenant?.status === 'active')
        .map((tenant) => ({
          tenantId: tenant?.tenantId,
          slug: tenant?.slug,
          displayName: tenant?.displayName,
          url: tenantOrigin(this.config, String(tenant?.slug)),
        }))
        .sort((a, b) => String(a.displayName).localeCompare(String(b.displayName))),
    };
  }
}

const createInvitationBody = z.strictObject({
  email: z.email().max(254),
  roleKeys: z
    .array(z.string().regex(/^[a-z][a-z0-9_]{1,62}$/))
    .min(1)
    .max(20),
});

const acceptInvitationBody = z.strictObject({
  token: z.string().regex(/^[A-Za-z0-9_-]{20,200}$/),
});

@Controller('v1/invitations')
export class InvitationsController {
  constructor(
    @Inject(IDENTITY_CLIENT) private readonly identity: IdentityClient,
    @Inject(GATEWAY_CONFIG) private readonly config: GatewayConfig,
  ) {}

  /**
   * Invites someone by email. The link always points at the organisation's own address, built
   * here rather than taken from the client.
   */
  @Post()
  @HttpCode(201)
  @RequirePermission('member:invite')
  create(@Req() request: FastifyRequest, @Body() body: unknown) {
    const input = parseInput(createInvitationBody, body);
    const tenant = tenantOf(request);
    return this.identity.createInvitation({
      cookieHeader: cookieOf(request),
      email: input.email,
      roleKeys: input.roleKeys,
      organisationName: tenant.displayName,
      acceptUrl: `${tenantOrigin(this.config, tenant.slug)}/invitations/accept`,
    });
  }

  /** The invitee is not a member yet, so identity checks the session and the email match itself. */
  @Post('accept')
  @HttpCode(200)
  @Public()
  accept(@Req() request: FastifyRequest, @Body() body: unknown) {
    const input = parseInput(acceptInvitationBody, body);
    const cookie = cookieOf(request);
    if (!cookie) throw problem('UNAUTHENTICATED', 'Sign-in required');
    return this.identity.acceptInvitation({ cookieHeader: cookie, token: input.token });
  }
}

const listAuditQuery = z.strictObject({
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
  pageToken: z.string().max(2048).optional(),
  eventTypePrefix: z
    .string()
    .regex(/^[a-z0-9_.]{1,100}$/)
    .optional(),
  actorId: z.string().min(1).max(200).optional(),
});

interface AuditEventReply {
  seq: string;
  eventId: string;
  eventType: string;
  schemaVersion: number;
  occurredAt: string;
  recordedAt: string;
  actorType: string;
  actorId: string;
  correlationId: string;
  payloadJson: string;
  hash: string;
}

@Controller('v1/audit-events')
export class AuditController {
  constructor(@Inject(AUDIT_UPSTREAM) private readonly audit: GrpcUpstream) {}

  @Get()
  @RequirePermission('audit:read')
  async list(@Query() query: unknown) {
    const input = parseInput(listAuditQuery, query);
    const reply = await this.audit.unary<{ events: AuditEventReply[]; nextPageToken: string }>(
      'listAuditEvents',
      {
        pageSize: input.pageSize ?? 0,
        pageToken: input.pageToken ?? '',
        eventTypePrefix: input.eventTypePrefix ?? '',
        actorId: input.actorId ?? '',
      },
      { retries: 1 },
    );
    return {
      events: reply.events.map(({ payloadJson, seq, ...event }) => ({
        ...event,
        seq: Number(seq),
        payload: JSON.parse(payloadJson || '{}') as unknown,
      })),
      nextPageToken: reply.nextPageToken || null,
    };
  }

  /** Recomputes the organisation's audit chain. */
  @Get('verification')
  @RequirePermission('audit:read')
  async verify() {
    const reply = await this.audit.unary<{
      valid: boolean;
      checkedCount: string;
      firstInvalidSeq: string;
    }>('verifyAuditChain', {}, { deadlineMs: 30_000 });
    return {
      valid: reply.valid,
      checkedCount: Number(reply.checkedCount),
      firstInvalidSeq: Number(reply.firstInvalidSeq) || null,
    };
  }
}
