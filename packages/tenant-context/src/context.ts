import { AsyncLocalStorage } from 'node:async_hooks';
import { z } from 'zod';

/**
 * Who is acting. `user` is a signed-in person, `service` is another Bloomonn service acting on a
 * user's behalf or its own, `system` is a scheduled or platform job.
 */
export const actorSchema = z.object({
  type: z.enum(['user', 'service', 'system']),
  id: z.string().min(1).max(200),
});
export type Actor = z.infer<typeof actorSchema>;

/**
 * Everything a tenant-scoped operation needs to know about where it runs.
 * Built only after the gateway (or a consumer) has verified membership; never from raw client input.
 */
export const tenantContextSchema = z.object({
  tenantId: z.uuid(),
  cellId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/, 'cellId must be a lowercase slug'),
  actor: actorSchema,
  correlationId: z.string().min(8).max(128),
});
export type TenantContext = Readonly<z.infer<typeof tenantContextSchema>>;

export class MissingTenantContextError extends Error {
  constructor() {
    super(
      'No tenant context is set for this operation. Tenant-scoped work must run inside runWithTenantContext().',
    );
    this.name = 'MissingTenantContextError';
  }
}

export class InvalidTenantContextError extends Error {
  constructor(public readonly issues: readonly string[]) {
    super(`Invalid tenant context: ${issues.join('; ')}`);
    this.name = 'InvalidTenantContextError';
  }
}

const storage = new AsyncLocalStorage<TenantContext>();

/** Validates input and returns a frozen context. Throws InvalidTenantContextError on bad input. */
export function parseTenantContext(input: unknown): TenantContext {
  const result = tenantContextSchema.safeParse(input);
  if (!result.success) {
    throw new InvalidTenantContextError(
      result.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`),
    );
  }
  return Object.freeze({ ...result.data, actor: Object.freeze({ ...result.data.actor }) });
}

/**
 * Runs `fn` with the given tenant context. Nested calls must stay in the same tenant: switching
 * tenants inside an existing context is refused, so a bug cannot silently cross tenants.
 */
export function runWithTenantContext<T>(input: unknown, fn: () => T): T {
  const context = parseTenantContext(input);
  const current = storage.getStore();
  if (current && current.tenantId !== context.tenantId) {
    throw new InvalidTenantContextError(['cannot switch tenant inside an existing tenant context']);
  }
  return storage.run(context, fn);
}

/** Returns the current context or throws. Use in any code that touches tenant data. */
export function getTenantContext(): TenantContext {
  const context = storage.getStore();
  if (!context) {
    throw new MissingTenantContextError();
  }
  return context;
}

/** Returns the current context or undefined, for code that also runs outside tenant scope. */
export function findTenantContext(): TenantContext | undefined {
  return storage.getStore();
}
