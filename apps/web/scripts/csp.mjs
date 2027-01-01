// After `next build`: computes a strict Content-Security-Policy for the static export. Next.js
// inlines small bootstrap scripts, so instead of allowing every inline script the policy lists the
// SHA-256 of each one. The result is written to out/_security-headers.json for the edge (and the
// local server in serve.mjs) to send with every page.
import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'out');

async function* htmlFiles(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* htmlFiles(path);
    else if (entry.name.endsWith('.html')) yield path;
  }
}

const hashes = new Set();
const inline = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g;
for await (const file of htmlFiles(out)) {
  const html = await readFile(file, 'utf8');
  for (const match of html.matchAll(inline)) {
    const body = match[1] ?? '';
    if (body) hashes.add(`'sha256-${createHash('sha256').update(body).digest('base64')}'`);
  }
}

/** The API origin for the desktop build; same origin otherwise. */
const api = process.env.NEXT_PUBLIC_API_ORIGIN ?? '';

const policy = [
  "default-src 'self'",
  `script-src 'self' ${[...hashes].sort().join(' ')}`,
  // Radix positions menus with inline style attributes.
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  `connect-src 'self'${api ? ` ${api}` : ''}`,
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const headers = {
  'content-security-policy': policy,
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'cross-origin-opener-policy': 'same-origin',
};
await writeFile(join(out, '_security-headers.json'), `${JSON.stringify(headers, null, 2)}\n`);
console.log(`CSP written with ${hashes.size} inline script hashes`);
