# ADR-0004: Identity with Better Auth

- Status: Accepted
- Date: 2026-12-12
- Deciders: Gurshobit (CTO)

## Context

[Security.md](../engineering/Security.md) requires OIDC/OAuth2, SAML federation, MFA for privileged users,
short sessions with revocation, and later SCIM. Raavi Labs standardises on Better Auth, with 2FA and
passkeys mandatory for system users and email OTP sent through Resend.

## Decision

The `identity` service embeds Better Auth for authentication: email OTP through Resend, TOTP 2FA,
passkeys, sessions and revocation, and its SSO plugin for OIDC and SAML. 2FA or passkeys are mandatory for
system users and for privileged tenant roles.

Authorization is not delegated to Better Auth. The identity service owns tenant memberships, roles,
permissions and field-level policies, and `packages/authz` enforces them in every service.

## Consequences

- No separate identity server to run.
- SCIM provisioning support must be confirmed before Phase 3 (Core HR); if missing it is built in the
  identity service.
- Better Auth tables live in the identity service's own database.

## Implementation notes (2027-01-01)

- Bloomonn is passwordless: email OTP, passkeys and SSO. Better Auth's two-factor plugin only
  challenges password sign-ins, so each session records its authentication methods (`amr`, RFC 8176)
  and the identity service enforces MFA itself: privileged roles (owner, admin) take effect only in a
  session that used a passkey, an authenticator app code or a backup code. Sign-in by email code
  alone gives the person their non-privileged roles and a `step_up_required` flag.
- SSO sessions are not counted as MFA by default. Trusting a tenant's identity provider to enforce
  MFA will be a per-tenant setting.
- Self sign-up is off: people join by invitation (or tenant bootstrap), which creates their login.
- SSO provider management is not exposed over HTTP; the platform console registers providers
  (Phase 2).
- Auth cookies are host-only per tenant host. Passkeys use the platform domain as relying party ID,
  so they work on every tenant subdomain; custom domains need their own (with provisioning).
- Auth tables are platform tables in the identity database (a person can belong to several
  tenants). Memberships, roles, grants and invitations are tenant tables with RLS.
