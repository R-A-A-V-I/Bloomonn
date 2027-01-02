# Phase 2 exit gate: evidence

Plan-Phases.md asks for provisioning, retry and suspension lifecycle tests, and the definition of done in
Skills.md.

| Gate item | Evidence |
| --- | --- |
| Set-up, retry and suspension | `services/tenancy-billing/test/controlplane.integration.test.ts` (failure at each kind of step, continued retry, duplicate requests, suspension and billing); `apps/web/e2e/control-plane.spec.ts` (the same journey in a browser) |
| Subscriptions, invoices, payments | Same suite for proration, renewal, trials, overdue, cancellation, duplicate and late payments; unit tests for money and Stripe signatures |
| Tenant isolation and authorization | `tests/isolation`: every billing and console route ([matrix](../security/tenant-isolation.md)) |
| Accessibility | axe with WCAG 2.2 AA on every new screen and dialog in `apps/web/e2e` |
| API and events | `packages/contracts`: protobuf, `openapi/gateway.v1.json`, event topics |
| Audit | Every change emits an event to the organisation's audit log; plan changes go to `platform_audit_log` |
| Migrations with rollback | Tenancy 0002 and 0003, identity 0004: applied, rolled back and applied again with an identical schema |
| Demo and runbook | [Control plane runbook](../runbooks/control-plane.md) |
| Decisions | [ADR-0012](../adr/0012-control-plane-and-billing.md) |

Not proven: a payment through Stripe itself (needs keys) and email delivery through Resend (needs a key and
a domain).

Needed before charging a customer: registered issuer name, address and tax number; real plans and prices;
Stripe keys; an accountant's advice on tax and invoice layout. The open items in
[phase-1-exit.md](phase-1-exit.md) still apply.
