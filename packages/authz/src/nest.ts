import {
  ForbiddenException,
  SetMetadata,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { assertPermissionName, authorize, type Principal } from './policy.js';

export const PERMISSION_KEY = 'bloomonn:permission';
export const PUBLIC_KEY = 'bloomonn:public';

/** Marks a handler as needing `permission`. Checked by PermissionGuard. */
export const RequirePermission = (permission: string) => {
  assertPermissionName(permission);
  return SetMetadata(PERMISSION_KEY, permission);
};

/** Marks a handler as reachable without a signed-in principal (health checks, sign-in). */
export const Public = () => SetMetadata(PUBLIC_KEY, true);

/** Reads the principal the authentication layer attached to the request or call. */
export type PrincipalResolver = (context: ExecutionContext) => Principal | undefined;

/**
 * Global guard. A handler with neither @RequirePermission nor @Public is refused, so a forgotten
 * decorator fails closed. Record-level checks still happen in the handler with `authorize`.
 *
 * Register it without decorators:
 *   { provide: APP_GUARD, useFactory: (r: Reflector) => new PermissionGuard(r, resolver), inject: [Reflector] }
 */
export class PermissionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly resolvePrincipal: PrincipalResolver,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) return true;
    const permission = this.reflector.getAllAndOverride<string>(PERMISSION_KEY, targets);
    if (!permission) {
      throw new ForbiddenException('This operation has no permission rule and is refused.');
    }
    const principal = this.resolvePrincipal(context);
    if (!principal) throw new UnauthorizedException();
    const decision = authorize(principal, permission);
    if (!decision.allowed) throw new ForbiddenException();
    return true;
  }
}
