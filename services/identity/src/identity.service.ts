import { randomBytes } from 'node:crypto';
import {
  AppError,
  createEvent,
  OPERATOR_ROLE_PERMISSIONS,
  type OperatorRole,
  type PlatformPermission,
} from '@bloomonn/contracts';
import type { Grant } from '@bloomonn/authz';
import type { Database } from '@bloomonn/db';
import type { EmailSender } from '@bloomonn/email';
import { addToOutbox } from '@bloomonn/messaging';
import type { Logger } from '@bloomonn/observability';
import { getTenantContext } from '@bloomonn/tenant-context';
import { isStrong, parseAmr, type AuthMethod } from './amr.js';
import type { Auth } from './auth.js';
import { bootstrapTenantAccess } from './bootstrap.js';
import type { IdentityConfig } from './config.js';
import { EMAIL } from './email-address.js';
import { invitationEmail, ownerWelcomeEmail } from './email.js';
import { hashToken, memberships } from './memberships.repository.js';
import { findOperator } from './operators.js';
import { covers, hasTenantGrant, mergeGrants } from './permissions.js';

export const INVITATION_TTL_DAYS = 7;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** The only service that may set up a tenant's access. */
const PROVISIONING_SERVICE = 'tenancy-billing';

export interface AuthenticatedSession {
  user: { id: string; email: string; name: string; emailVerified: boolean };
  session: { id: string; expiresAt: Date; amr: AuthMethod[]; mfa: boolean };
}

export interface Principal extends AuthenticatedSession {
  roleKeys: string[];
  grants: Grant[];
  stepUpRequired: boolean;
}

export interface Operator extends AuthenticatedSession {
  role: OperatorRole;
  permissions: readonly PlatformPermission[];
  stepUpRequired: boolean;
}

/**
 * Identity use cases. Sessions are validated by Better Auth; memberships are read and written in
 * tenant transactions (RLS). Every tenant write adds an audit event to the outbox in the same
 * transaction.
 */
export class IdentityService {
  constructor(
    private readonly auth: Auth,
    private readonly db: Database,
    private readonly email: EmailSender,
    private readonly config: IdentityConfig,
    private readonly logger: Logger,
  ) {}

  async authenticate(cookieHeader: string): Promise<AuthenticatedSession> {
    if (!cookieHeader || cookieHeader.length > 8192) {
      throw new AppError('UNAUTHENTICATED', 'Sign-in required');
    }
    const result = await this.auth.api.getSession({
      // Session lookup does not depend on the host; the platform host satisfies Better Auth's
      // base URL resolution for server-side calls.
      headers: new Headers({ cookie: cookieHeader, host: this.config.PLATFORM_BASE_DOMAIN }),
      query: { disableRefresh: true },
    });
    if (!result) throw new AppError('UNAUTHENTICATED', 'Sign-in required');
    const amr = parseAmr((result.session as { amr?: unknown }).amr);
    return {
      user: {
        id: result.user.id,
        email: result.user.email,
        name: result.user.name,
        emailVerified: result.user.emailVerified,
      },
      session: {
        id: result.session.id,
        expiresAt: new Date(result.session.expiresAt),
        amr,
        mfa: isStrong(amr),
      },
    };
  }

  /** Must run in tenant context. The context's user actor, if any, must be the session's user. */
  async resolvePrincipal(cookieHeader: string): Promise<Principal> {
    const authenticated = await this.authenticate(cookieHeader);
    const context = getTenantContext();
    if (context.actor.type === 'user' && context.actor.id !== authenticated.user.id) {
      throw new AppError('PERMISSION_DENIED', 'Session does not match the caller');
    }
    return this.db.withTenantTransaction(async (tx) => {
      const membership = await memberships.findMembership(tx, authenticated.user.id);
      if (!membership || membership.status !== 'active') {
        throw new AppError('PERMISSION_DENIED', 'No active membership in this organisation');
      }
      const roles = await memberships.rolesOfMember(tx, authenticated.user.id);
      const effective = roles.filter((role) => !role.privileged || authenticated.session.mfa);
      return {
        ...authenticated,
        roleKeys: effective.map((r) => r.key),
        grants: mergeGrants(effective.flatMap((r) => r.grants)),
        stepUpRequired: effective.length < roles.length,
      };
    });
  }

  /** Bloomonn staff. Runs without tenant context; tenant roles play no part. */
  async resolveOperator(cookieHeader: string): Promise<Operator> {
    const authenticated = await this.authenticate(cookieHeader);
    const operator = await this.db.withPlatformTransaction((tx) =>
      findOperator(tx, authenticated.user.id),
    );
    if (operator?.status !== 'active') {
      throw new AppError('PERMISSION_DENIED', 'This console is for Bloomonn operators');
    }
    const strong = authenticated.session.mfa;
    return {
      ...authenticated,
      role: operator.role,
      permissions: strong ? OPERATOR_ROLE_PERMISSIONS[operator.role] : [],
      stepUpRequired: !strong,
    };
  }

  /** System roles and the first owner of the tenant in context. Idempotent. */
  async provisionTenantAccess(ownerEmail: string, ownerName: string): Promise<string> {
    this.requireProvisioning();
    return (await bootstrapTenantAccess(this.db, ownerEmail, ownerName)).userId;
  }

  async sendOwnerWelcome(input: {
    ownerUserId: string;
    organisationName: string;
    signInUrl: string;
  }): Promise<void> {
    this.requireProvisioning();
    const url = this.platformUrl(input.signInUrl);
    const organisation = input.organisationName.trim();
    if (!url || !organisation || organisation.length > 200 || !UUID.test(input.ownerUserId)) {
      throw new AppError('INVALID_ARGUMENT', 'The welcome email is not valid');
    }
    const person = await this.db.withTenantTransaction(async (tx) => {
      const roles = await memberships.rolesOfMember(tx, input.ownerUserId);
      if (!roles.some((role) => role.key === 'owner')) return undefined;
      return memberships.userEmail(tx, input.ownerUserId);
    });
    if (!person) throw new AppError('NOT_FOUND', 'This person does not own the organisation');
    try {
      await this.email.send(ownerWelcomeEmail(person.email, organisation, url.toString()));
    } catch (error) {
      this.logger.error({ err: error }, 'owner welcome email failed');
      throw new AppError('UNAVAILABLE', 'The welcome email could not be sent. Try again.');
    }
  }

  private requireProvisioning(): void {
    const { actor } = getTenantContext();
    if (actor.type !== 'service' || actor.id !== PROVISIONING_SERVICE) {
      throw new AppError('PERMISSION_DENIED', 'Only provisioning can do this');
    }
  }

  async listUserTenants(cookieHeader: string) {
    const { user } = await this.authenticate(cookieHeader);
    return this.db.withPlatformTransaction((tx) => memberships.listUserTenants(tx, user.id));
  }

  async createInvitation(input: {
    cookieHeader: string;
    email: string;
    roleKeys: string[];
    organisationName: string;
    acceptUrl: string;
  }): Promise<{ invitationId: string; expiresAt: Date }> {
    const principal = await this.resolvePrincipal(input.cookieHeader);
    if (!hasTenantGrant(principal.grants, 'member:invite')) {
      throw new AppError('PERMISSION_DENIED', 'You cannot invite people to this organisation');
    }
    const email = input.email.trim().toLowerCase();
    const violations = [];
    if (!EMAIL.test(email)) {
      violations.push({
        field: 'email',
        reason: 'INVALID_EMAIL',
        description: 'Enter a valid email address',
      });
    }
    const roleKeys = [...new Set(input.roleKeys)];
    if (roleKeys.length === 0 || roleKeys.length > 20) {
      violations.push({
        field: 'role_keys',
        reason: 'INVALID_ROLES',
        description: 'Choose 1 to 20 roles',
      });
    }
    const organisation = input.organisationName.trim();
    if (organisation.length === 0 || organisation.length > 200) {
      violations.push({
        field: 'organisation_name',
        reason: 'INVALID_NAME',
        description: 'Required, at most 200 characters',
      });
    }
    const acceptUrl = this.platformUrl(input.acceptUrl);
    if (!acceptUrl) {
      violations.push({
        field: 'accept_url',
        reason: 'INVALID_URL',
        description: 'Must be an https URL on a Bloomonn host',
      });
    }
    if (violations.length > 0 || !acceptUrl) {
      throw new AppError('INVALID_ARGUMENT', 'The invitation is not valid', {
        fieldViolations: violations,
      });
    }

    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + INVITATION_TTL_DAYS * 24 * 3600 * 1000);
    const invitationId = await this.db.withTenantTransaction(async (tx) => {
      const roles = await memberships.rolesByKeys(tx, roleKeys);
      if (roles.length !== roleKeys.length) {
        throw new AppError('INVALID_ARGUMENT', 'Unknown role', {
          fieldViolations: [
            {
              field: 'role_keys',
              reason: 'UNKNOWN_ROLE',
              description: 'One or more roles do not exist',
            },
          ],
        });
      }
      // No handing out access you do not have, and privileged roles only from a privileged session.
      if (
        !covers(
          principal.grants,
          roles.flatMap((r) => r.grants),
        )
      ) {
        throw new AppError('PERMISSION_DENIED', 'You cannot give access you do not have');
      }
      if (roles.some((r) => r.privileged) && !principal.session.mfa) {
        throw new AppError(
          'PERMISSION_DENIED',
          'Verify with your second factor to give admin roles',
        );
      }
      await memberships.ensureUser(tx, email, email.split('@')[0] ?? email);
      const id = await memberships.createInvitation(tx, {
        email,
        tokenHash: hashToken(token),
        invitedBy: principal.user.id,
        expiresAt,
        roleIds: roles.map((r) => r.roleId),
      });
      await addToOutbox(
        tx,
        createEvent({
          eventType: 'identity.invitation.created',
          schemaVersion: 1,
          payload: {
            invitationId: id,
            invitedBy: principal.user.id,
            roleKeys,
            expiresAt: expiresAt.toISOString(),
          },
        }),
      );
      return id;
    });

    acceptUrl.searchParams.set('token', token);
    try {
      await this.email.send(
        invitationEmail(email, organisation, acceptUrl.toString(), INVITATION_TTL_DAYS),
      );
    } catch (error) {
      this.logger.error({ err: error, invitationId }, 'invitation email failed');
      // Sending again creates a new invitation and revokes this one.
      throw new AppError('UNAVAILABLE', 'The invitation email could not be sent. Try again.');
    }
    this.logger.info({ event: 'identity.invitation_sent', invitationId }, 'invitation sent');
    return { invitationId, expiresAt };
  }

  async acceptInvitation(cookieHeader: string, token: string): Promise<{ roleKeys: string[] }> {
    const { user } = await this.authenticate(cookieHeader);
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
      throw new AppError('NOT_FOUND', 'Invitation not found or no longer valid');
    }
    if (!user.emailVerified) {
      throw new AppError('FAILED_PRECONDITION', 'Verify your email address first');
    }
    return this.db.withTenantTransaction(async (tx) => {
      const invitation = await memberships.findInvitationForUpdate(tx, hashToken(token));
      if (!invitation || invitation.status !== 'pending' || invitation.expires_at <= new Date()) {
        throw new AppError('NOT_FOUND', 'Invitation not found or no longer valid');
      }
      if (invitation.email !== user.email.toLowerCase()) {
        // Same answer as a missing invitation, so a token cannot be probed with another account.
        throw new AppError('NOT_FOUND', 'Invitation not found or no longer valid');
      }
      const existing = await memberships.findMembership(tx, user.id);
      if (existing?.status === 'suspended') {
        throw new AppError('FAILED_PRECONDITION', 'Your access to this organisation is suspended');
      }
      const roleIds = await memberships.invitationRoleIds(tx, invitation.invitation_id);
      await memberships.addMember(tx, user.id, roleIds);
      await memberships.markAccepted(tx, invitation.invitation_id, user.id);
      const roles = await memberships.rolesOfMember(tx, user.id);
      await addToOutbox(
        tx,
        createEvent({
          eventType: 'identity.membership.created',
          schemaVersion: 1,
          payload: {
            userId: user.id,
            invitationId: invitation.invitation_id,
            roleKeys: roles.map((r) => r.key),
          },
        }),
      );
      return { roleKeys: roles.map((r) => r.key) };
    });
  }

  private platformUrl(value: string): URL | undefined {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return undefined;
    }
    const base = this.config.PLATFORM_BASE_DOMAIN;
    const https =
      url.protocol === 'https:' ||
      (this.config.NODE_ENV !== 'production' && url.protocol === 'http:');
    const host = url.hostname.toLowerCase();
    const onPlatform = host === base || host.endsWith(`.${base}`);
    if (!https || !onPlatform || url.username || url.password) return undefined;
    url.search = '';
    url.hash = '';
    return url;
  }
}
