/**
 * Turns service replies into the public JSON shape: enum names lose their protobuf prefix
 * (`INVOICE_STATUS_OPEN` becomes `open`, unspecified becomes null) and empty times become null.
 * Amounts stay decimal strings, because they can be larger than a JSON number holds exactly.
 */
const ENUM_KEYS = new Set(['status', 'interval', 'subscriptionStatus', 'provisioningStatus']);
const ENUM =
  /^(?:SUBSCRIPTION_STATUS|BILLING_INTERVAL|INVOICE_STATUS|PROVISIONING_STATUS|TENANT_STATUS)_([A-Z_]+)$/;
const TIME_KEYS = new Set([
  'completedAt',
  'currentPeriodEnd',
  'currentPeriodStart',
  'expiresAt',
  'paidAt',
  'trialEndsAt',
]);

export function present(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(present);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]: [string, unknown]) => {
      if (typeof item === 'string') {
        const name = ENUM_KEYS.has(key) ? ENUM.exec(item)?.[1] : undefined;
        if (name) return [key, name === 'UNSPECIFIED' ? null : name.toLowerCase()];
        if (item === '' && TIME_KEYS.has(key)) return [key, null];
        return [key, item];
      }
      return [key, present(item)];
    }),
  );
}

/** A page of results: an empty token becomes null, as in every list of this API. */
export function presentPage(reply: { nextPageToken: string }): unknown {
  return { ...(present(reply) as object), nextPageToken: reply.nextPageToken || null };
}
