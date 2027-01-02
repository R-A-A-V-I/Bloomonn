import type { NextConfig } from 'next';

const dev = process.env.NODE_ENV !== 'production';
/** Local gateway; in production the edge routes /v1 on every organisation address to the gateway. */
const gateway = process.env.BLOOMONN_DEV_GATEWAY ?? 'http://127.0.0.1:8080';

const config: NextConfig = {
  // A static, client-rendered build: no Next.js server in production, so the same files can be
  // served from the edge or loaded by the Electron desktop app (ADR-0011).
  ...(dev ? {} : { output: 'export' as const }),
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ['@bloomonn/ui', '@bloomonn/web-kit'],
  images: { unoptimized: true },
  // Development only: forward the API to the local gateway, keeping the browser's Host.
  ...(dev
    ? {
        async rewrites() {
          return [{ source: '/v1/:path*', destination: `${gateway}/v1/:path*` }];
        },
      }
    : {}),
};

export default config;
