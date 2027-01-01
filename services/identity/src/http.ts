import { createServer, type Server } from 'node:http';
import { toNodeHandler } from 'better-auth/node';
import type { Logger } from '@bloomonn/observability';
import { AUTH_BASE_PATH, type Auth } from './auth.js';

/**
 * Better Auth's HTTP API. Bound to a private address and reached only through the gateway, which
 * terminates TLS, sets X-Forwarded-Host/Proto/For and applies per-tenant rate limits.
 */
export function createAuthHttpServer(auth: Auth, logger: Logger, platformDomain: string): Server {
  const handle = toNodeHandler(auth);
  const allowedHost = (value: string | undefined) => {
    const host = (value ?? '').split(',')[0]?.trim().toLowerCase().replace(/:\d+$/, '') ?? '';
    return host === platformDomain || host.endsWith(`.${platformDomain}`);
  };
  const server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    if (path === '/healthz' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' }).end('ok');
      return;
    }
    if (path !== AUTH_BASE_PATH && !path.startsWith(`${AUTH_BASE_PATH}/`)) {
      res.writeHead(404, { 'content-type': 'application/problem+json' });
      res.end(JSON.stringify({ type: 'about:blank', title: 'Not found', status: 404 }));
      return;
    }
    const forwarded = req.headers['x-forwarded-host'];
    const host = Array.isArray(forwarded) ? forwarded[0] : (forwarded ?? req.headers.host);
    if (!allowedHost(host)) {
      res.writeHead(400, { 'content-type': 'application/problem+json' });
      res.end(JSON.stringify({ type: 'about:blank', title: 'Unknown host', status: 400 }));
      return;
    }
    res.setHeader('cache-control', 'no-store');
    handle(req, res).catch((error: unknown) => {
      logger.error({ err: error }, 'auth request failed');
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/problem+json' });
      res.end(JSON.stringify({ type: 'about:blank', title: 'Something went wrong', status: 500 }));
    });
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  server.maxHeadersCount = 100;
  return server;
}

export function listen(server: Server, address: string): Promise<void> {
  const colon = address.lastIndexOf(':');
  const host = address.slice(0, colon).replace(/^\[|\]$/g, '');
  const port = Number(address.slice(colon + 1));
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });
}

export function close(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeIdleConnections();
  });
}
