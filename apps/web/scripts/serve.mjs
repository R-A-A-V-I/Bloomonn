// Serves the static build the way the production edge does: pages from out/, the API at /v1
// forwarded to the gateway with the browser's Host, and the security headers from csp.mjs.
// For local use and the browser tests; production uses the edge proxy with the same rules.
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer, request as forward } from 'node:http';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'out');
const gateway = new URL(process.env.BLOOMONN_DEV_GATEWAY ?? 'http://127.0.0.1:8080');
const [host = '127.0.0.1', port = '3000'] = (
  process.env.WEB_BIND_ADDRESS ?? '127.0.0.1:3000'
).split(':');

/** Re-read after each rebuild: the CSP lists the build's inline script hashes. */
let security = { mtime: 0, headers: {} };
async function securityHeaders() {
  const file = join(root, '_security-headers.json');
  const { mtimeMs } = await stat(file);
  if (mtimeMs !== security.mtime)
    security = { mtime: mtimeMs, headers: JSON.parse(await readFile(file, 'utf8')) };
  return security.headers;
}

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

async function resolveFile(pathname) {
  const clean = normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, '');
  const base = join(root, clean);
  if (base !== root && !base.startsWith(root + sep)) return undefined;
  for (const candidate of [base, `${base}.html`, join(base, 'index.html')]) {
    try {
      if ((await stat(candidate)).isFile()) return candidate;
    } catch {
      // try the next form
    }
  }
  return undefined;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://local');
  if (url.pathname === '/v1' || url.pathname.startsWith('/v1/')) {
    const upstream = forward(
      {
        hostname: gateway.hostname,
        port: gateway.port,
        method: req.method,
        path: req.url,
        headers: {
          ...req.headers,
          'x-forwarded-host': req.headers.host ?? '',
          'x-forwarded-proto': 'http',
          'x-forwarded-for': req.socket.remoteAddress ?? '',
        },
      },
      (reply) => {
        res.writeHead(reply.statusCode ?? 502, reply.headers);
        reply.pipe(res);
      },
    );
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/problem+json' });
      res.end(
        JSON.stringify({
          status: 502,
          code: 'UNAVAILABLE',
          detail: 'The gateway is not reachable',
        }),
      );
    });
    req.pipe(upstream);
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405).end();
    return;
  }
  const file = (await resolveFile(url.pathname)) ?? join(root, '404.html');
  const status = file.endsWith(`${sep}404.html`) && url.pathname !== '/404' ? 404 : 200;
  const immutable = url.pathname.startsWith('/_next/static/');
  res.writeHead(status, {
    ...(await securityHeaders()),
    'content-type': types[extname(file)] ?? 'application/octet-stream',
    'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  if (req.method === 'HEAD') res.end();
  else createReadStream(file).pipe(res);
});

server.listen(Number(port), host, () => {
  console.log(`Bloomonn web on http://${host}:${port}, API via ${gateway.origin}`);
});
