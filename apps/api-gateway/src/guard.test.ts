import 'reflect-metadata';
import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import type { GatewayConfig } from './config.js';
import { Authenticated, RequireFeature } from './decorators.js';
import { Entitlements } from './entitlements.js';
import { GatewayGuard } from './guard.js';
import type { IdentityClient } from './identity-client.js';
import type { RateLimiter } from './rate-limit.js';

/** Modules arrive in Phase 3; this proves the plan check they will use. */
class PayrollController {
  @Authenticated()
  @RequireFeature('module.payroll')
  run() {
    return 'paid';
  }
}

function setup(entitlementKeys: string[]) {
  let calls = 0;
  const entitlements = new Entitlements({
    unary: <T>() => {
      calls += 1;
      return Promise.resolve({ entitlementKeys } as T);
    },
  });
  const guard = new GatewayGuard(
    new Reflector(),
    {
      resolvePrincipal: () =>
        Promise.resolve({
          user: { userId: 'u1', email: 'a@b.example', name: 'A' },
          roleKeys: [],
          grants: [],
          stepUpRequired: false,
        }),
    } as unknown as IdentityClient,
    {
      hit: () => Promise.resolve({ allowed: true, limit: 1, remaining: 1, resetSeconds: 1 }),
    } as unknown as RateLimiter,
    { RATE_LIMIT_TENANT_PER_MINUTE: 1 } as GatewayConfig,
    entitlements,
  );
  const request = {
    headers: { cookie: 'session' },
    gateway: {
      correlationId: 'corr-12345',
      tenant: { tenantId: '0b6c1f6e-5d1a-4c7e-9a43-6f1d2b9e7c11', cellId: 'cell-1' },
    },
  };
  const context = {
    getHandler: () => PayrollController.prototype.run,
    getClass: () => PayrollController,
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => ({ header: () => undefined }),
    }),
  } as unknown as ExecutionContext;
  return { run: () => guard.canActivate(context), calls: () => calls };
}

describe('@RequireFeature', () => {
  it('lets an organisation use a module in its plan and asks billing only once', async () => {
    const { run, calls } = setup(['module.people', 'module.payroll']);
    expect(await run()).toBe(true);
    expect(await run()).toBe(true);
    expect(calls()).toBe(1);
  });

  it('refuses a module outside the plan', async () => {
    await expect(setup(['module.people']).run()).rejects.toMatchObject({
      code: 'FAILED_PRECONDITION',
    });
  });
});
