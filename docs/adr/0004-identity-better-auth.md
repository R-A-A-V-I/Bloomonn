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
