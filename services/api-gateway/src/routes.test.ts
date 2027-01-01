import 'reflect-metadata';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { describe, expect, it } from 'vitest';
import { PERMISSION_KEY, PUBLIC_KEY } from '@bloomonn/authz';
import {
  AuditController,
  HealthController,
  InvitationsController,
  MeController,
} from './controllers.js';
import { AUTHENTICATED_KEY } from './decorators.js';

const controllers = [HealthController, MeController, InvitationsController, AuditController];

function routes() {
  return controllers.flatMap((controller) => {
    const base = String(Reflect.getMetadata(PATH_METADATA, controller) ?? '');
    const prototype = controller.prototype as unknown as Record<string, unknown>;
    return Object.getOwnPropertyNames(prototype)
      .filter((name) => name !== 'constructor')
      .map((name) => prototype[name] as object)
      .filter((handler) => Reflect.getMetadata(METHOD_METADATA, handler) !== undefined)
      .map((handler) => ({
        path: `/${[base, String(Reflect.getMetadata(PATH_METADATA, handler) ?? '')].filter((p) => p && p !== '/').join('/')}`,
        isPublic: Reflect.getMetadata(PUBLIC_KEY, handler) === true,
        authenticated: Reflect.getMetadata(AUTHENTICATED_KEY, handler) === true,
        permission: Reflect.getMetadata(PERMISSION_KEY, handler) as string | undefined,
      }));
  });
}

describe('route access rules', () => {
  it('every route declares exactly one access rule', () => {
    const all = routes();
    expect(all.length).toBeGreaterThan(5);
    for (const route of all) {
      const rules = [route.isPublic, route.authenticated, route.permission !== undefined].filter(
        Boolean,
      );
      expect(rules, route.path).toHaveLength(1);
    }
  });

  it('keeps the public surface to the reviewed list', () => {
    expect(
      routes()
        .filter((route) => route.isPublic)
        .map((route) => route.path)
        .sort(),
    ).toEqual(['/healthz', '/readyz', '/v1/invitations/accept', '/v1/me/tenants']);
  });
});

describe('OpenAPI document', () => {
  it('describes exactly the routes the gateway serves', async () => {
    const { readFile } = await import('node:fs/promises');
    const { fileURLToPath } = await import('node:url');
    const file = fileURLToPath(import.meta.resolve('@bloomonn/contracts/openapi/gateway.v1.json'));
    const doc = JSON.parse(await readFile(file, 'utf8')) as { paths: Record<string, object> };
    const documented = Object.keys(doc.paths)
      .filter((path) => !path.startsWith('/v1/auth/'))
      .sort();
    expect(documented).toEqual(
      routes()
        .map((route) => route.path)
        .sort(),
    );
  });
});
