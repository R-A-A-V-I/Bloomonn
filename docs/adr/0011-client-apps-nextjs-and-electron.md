# ADR-0011: Client apps with Next.js, Electron and React Native, no Flutter

- Status: Accepted
- Date: 2027-01-01
- Deciders: Gurshobit (CTO)

## Context

The Bloomonn docs planned a Flutter mobile app, and ADR-0001 kept it, starting in Phase 3. Flutter is not
part of the Raavi Labs stack, so it would bring a second language, toolchain and component library that
the team would have to maintain next to the TypeScript web stack. On 2027-01-01 Gurshobit decided: "don't
use flutter can we use electron for apps and next.js for web". For phones, Gurshobit left the choice
to the architects ("decide what is best").

## Decision

- **Web**: Next.js, React, shadcn-style components and Tailwind (unchanged).
- **Desktop apps**: Electron, wrapping the same web shell. The Electron app is not built in Phase 1.
- **No Flutter.** The Flutter token export is dropped from `@bloomonn/design-tokens`. Tokens are produced
  as CSS variables and a Tailwind theme, which both the web app and Electron use.
- **iOS and Android: React Native with Expo**, starting in Phase 3 as the plan already had for mobile.
  It keeps one language (TypeScript) across every client and the backend, and lets the phone app share
  API types, validation, permission checks and translations with the web app. Screens are built
  natively for phones, not reused from the web. Expo handles builds, signing and over-the-air updates.
  Alternatives: Flutter (ruled out above: a second language and UI toolkit); a Capacitor wrapper or a
  PWA of the web shell (weaker on push notifications, background location for clock-in, offline use
  and app-store presence, which mobile self-service needs).
- **Design tokens for phones:** `@bloomonn/design-tokens` exports its values as plain TypeScript
  (hex colours, numbers in px, `font.family` as a single name, `gradientStops`), which React Native
  can use directly. A test keeps it that way.

To keep the web shell reusable in Electron:

- UI lives in `packages/ui` and tokens in `packages/design-tokens`, not inside `apps/web`.
- The web app calls the API only through the gateway's REST `/v1` contract (OpenAPI in
  `packages/contracts`) with a configurable origin. It uses no Next.js server features that Electron
  could not host, and it keeps no secrets in the browser.
- Sign-in stays cookie-based through Better Auth. The Electron app will load the organisation's
  address, so cookies, passkeys and the same-origin rules apply as they do in a browser.

## Consequences

- One language (TypeScript) across web, desktop, phones and services; one component library across web
  and desktop.
- Electron needs its own hardening when it is built: context isolation, no Node integration in the
  renderer, a strict CSP, signed auto-updates and an allow-list of the origins it may open.
- The phone app (`apps/mobile`) needs its own component set on the shared tokens, and its own release
  process through Expo and the app stores. Its sign-in uses Better Auth with secure token storage on the
  device, since the browser cookie model does not apply; that design is settled in Phase 3.
- Supersedes the mobile row of ADR-0001.
