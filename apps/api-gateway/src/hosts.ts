const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Normalises a Host value: lower case, no port, no trailing dot. Returns undefined for anything
 * that is not a plain DNS name (IP literals, user info, empty labels, over-long names).
 */
export function normaliseHost(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  let host = raw.trim().toLowerCase();
  const port = /:(\d{1,5})$/.exec(host);
  if (port) host = host.slice(0, -port[0].length);
  if (host.endsWith('.')) host = host.slice(0, -1);
  if (host.length === 0 || host.length > 253) return undefined;
  const labels = host.split('.');
  if (labels.length < 2 || !labels.every((part) => label.test(part))) return undefined;
  if (/^\d+$/.test(labels.at(-1) ?? '')) return undefined;
  return host;
}

/** Where operators work. A reserved name, so no organisation can ever have this address. */
export const CONSOLE_LABEL = 'console';

export type HostKind =
  { kind: 'platform' } | { kind: 'console' } | { kind: 'tenant'; host: string };

/** The bare base domain is the platform host; anything else may be a tenant host. */
export function classifyHost(host: string, baseDomain: string): HostKind {
  if (host === baseDomain) return { kind: 'platform' };
  if (host === `${CONSOLE_LABEL}.${baseDomain}`) return { kind: 'console' };
  return { kind: 'tenant', host };
}

/** Client IPs are grouped for rate limits: IPv4 per address, IPv6 per /64 (one customer network). */
export function rateLimitSubject(ip: string): string {
  if (!ip.includes(':')) return ip;
  const [head = '', tail = ''] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = ip.includes('::')
    ? [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right]
    : left;
  return `${groups
    .slice(0, 4)
    .map((group) => (group || '0').replace(/^0+(?=.)/, ''))
    .join(':')}::/64`;
}
