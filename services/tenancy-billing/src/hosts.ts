/**
 * Host parsing for tenant resolution (ADR-0006). A request host is either a subdomain of the platform
 * domain (`acme.bloomonn.com`) or a custom domain (`hr.acme.com`) that the tenant has verified.
 */

/** Subdomains the platform uses itself. They can never be tenant slugs. */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  'admin',
  'api',
  'app',
  'assets',
  'auth',
  'billing',
  'cdn',
  'console',
  'docs',
  'help',
  'id',
  'login',
  'mail',
  'status',
  'static',
  'support',
  'www',
]);

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TLD = /^[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

export type ParsedHost =
  { kind: 'subdomain'; slug: string } | { kind: 'custom'; hostname: string } | { kind: 'platform' };

export class InvalidHostError extends Error {
  constructor() {
    super('Host is not a valid DNS name');
    this.name = 'InvalidHostError';
  }
}

export function isValidSlug(slug: string): boolean {
  return LABEL.test(slug) && !RESERVED_SLUGS.has(slug);
}

/**
 * Lower-cases the host, removes a port and a trailing dot, and checks it is an ASCII DNS name.
 * Internationalised names must arrive in punycode (`xn--`), as browsers send them.
 */
export function normaliseHostname(host: string): string {
  let value = host.trim().toLowerCase();
  if (value.startsWith('[')) throw new InvalidHostError(); // IP literals never name a tenant
  const colon = value.lastIndexOf(':');
  if (colon !== -1) {
    const port = value.slice(colon + 1);
    if (!/^\d{1,5}$/.test(port)) throw new InvalidHostError();
    value = value.slice(0, colon);
  }
  if (value.endsWith('.')) value = value.slice(0, -1);
  if (value.length === 0 || value.length > 253) throw new InvalidHostError();
  const labels = value.split('.');
  const tld = labels.at(-1) ?? '';
  if (labels.length < 2 || !labels.every((label) => LABEL.test(label)) || !TLD.test(tld)) {
    throw new InvalidHostError();
  }
  return value;
}

export function parseHost(host: string, platformDomain: string): ParsedHost {
  const hostname = normaliseHostname(host);
  const base = normaliseHostname(platformDomain);
  if (hostname === base) return { kind: 'platform' };
  if (hostname.endsWith(`.${base}`)) {
    const prefix = hostname.slice(0, -(base.length + 1));
    // Only one label deep: `a.b.bloomonn.com` is not a tenant.
    if (prefix.includes('.') || RESERVED_SLUGS.has(prefix)) return { kind: 'platform' };
    return { kind: 'subdomain', slug: prefix };
  }
  return { kind: 'custom', hostname };
}
