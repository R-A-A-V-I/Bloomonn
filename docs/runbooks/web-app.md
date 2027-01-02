# Runbook: web app, design system and the local stack

## Packages

| Path                     | What it is                                                                                  |
| ------------------------ | ------------------------------------------------------------------------------------------- |
| `packages/design-tokens` | Brand and UI tokens as TypeScript values, CSS variables (`--bn-*`) and a Tailwind 4 theme.  |
| `packages/ui`            | Accessible React components on the tokens (Radix primitives, cva). Tested with axe.         |
| `packages/web-kit`       | What both web apps share: API client, sign-in, billing views, build and serve scripts.      |
| `apps/control-plane`     | The operator console, built the same way ([runbook](control-plane.md)).                     |
| `apps/web`               | The Next.js web workspace. Client-rendered, static export, talks only to the gateway `/v1`. |

The typeface is one token, `font.family` in `packages/design-tokens/src/tokens.ts` (Figtree,
provisional). Tokens stay plain values (hex, numbers, one family name) so the React Native app
(Phase 3, ADR-0011) can import them; a test enforces it. Contrast pairs are tested against WCAG AA.

## Run everything locally

```sh
docker compose -f infra/docker/compose.yaml --env-file infra/docker/.env up -d postgres valkey kafka mailpit
pnpm install && pnpm build
node scripts/local-stack.mjs --demo
```

`local-stack.mjs` runs every migration, seeds the demo when asked, then starts tenancy, identity,
audit, the gateway, the web app and the operator console (Ctrl+C stops them all). Secrets that must not be committed are
generated once into `.local/secrets.json` (git-ignored). It refuses to run with `NODE_ENV=production`.

The demo has two organisations with separate owners and one person in both:

| Address                               | Owners                                        |
| ------------------------------------- | --------------------------------------------- |
| http://acme.bloomonn.localhost:3000   | asha@acme.example, mira@consulting.example    |
| http://globex.bloomonn.localhost:3000 | lukas@globex.example, mira@consulting.example |

The operator console is at http://console.bloomonn.localhost:3100 (`operator@bloomonn.example`).

Sign-in codes and invitations land in Mailpit at http://127.0.0.1:8025. Owners must add an
authenticator app on first sign-in before their owner role takes effect.

For UI work, `pnpm --filter @bloomonn/web dev` runs Next.js on :3000 with hot reload and forwards
`/v1` to the gateway (`BLOOMONN_DEV_GATEWAY`, default http://127.0.0.1:8080). Stop the `web` process
of the local stack first, or it holds the port.

## How the web app is served

`pnpm --filter @bloomonn/web build` produces static files in `apps/web/out` and
`out/_security-headers.json`: a Content-Security-Policy that lists the SHA-256 of each inline script
Next.js emits (no `unsafe-inline` for scripts), plus nosniff, referrer, permissions and opener
policies. The edge in front of production must:

- serve `out/` for every organisation address, trying `<path>`, `<path>.html`, `<path>/index.html`,
  then `404.html` with status 404;
- send the headers from `_security-headers.json` with every page (re-read after each deploy, since
  the hashes change per build), and `immutable` caching only under `/_next/static/`;
- forward `/v1/*` to the gateway, keeping the browser's Host.

`packages/web-kit/scripts/serve.mjs` does exactly this and is what the local stack and the browser tests use.

## Rules for the web app

- No Next.js server features (route handlers, server actions, middleware): the same build must run
  behind the edge and inside the Electron app, and no secret may ever reach the browser.
- Navigation comes from `src/lib/navigation.ts` in DesignSystem.md order. A module adds its links
  when it ships; a section with no links stays hidden. Hiding a link is not security: every API
  checks permissions again.
- Every screen has loading, empty, error and permission-denied states (`StateView` from `@bloomonn/ui`).
- Redirect targets go through `safeNext`, which only accepts same-site paths.

## Browser tests

`apps/web/e2e` drives the real stack through Chromium: sign-in with emailed codes (read from
Mailpit), authenticator enrolment and step-up, the organisation switcher, invitations, the audit log
and its integrity check, the life of a customer from the operator console to a paid invoice, sign-out, and refusal of another organisation. Every screen gets a WCAG 2.2
AA scan with axe; any violation fails the test. Each run bootstraps a fresh owner, so runs can repeat.

```sh
node scripts/local-stack.mjs --demo     # in another terminal
pnpm --filter @bloomonn/web test:e2e
```

Sign-in codes are limited to 30 per address in five minutes. A few runs in a row reach that and fail with
"Too many requests"; wait and run again.

CI runs the same in the `browser` job. To refresh the typeface comparison screenshots:
`CAPTURE_TYPEFACES=/tmp/typefaces pnpm --filter @bloomonn/web exec playwright test e2e/typefaces.spec.ts --project desktop`.
