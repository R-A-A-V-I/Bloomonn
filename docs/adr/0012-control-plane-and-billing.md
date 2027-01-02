# ADR-0012: Control plane, subscriptions and billing

- Status: Proposed
- Date: 2027-01-02
- Deciders: Gurshobit (CTO), by reviewing the Phase 2 pull request

## Context

Phase 2 (Plan-Phases.md) turns the hand-seeded tenant registry into something Bloomonn can run a
business on: set up a customer, charge them, decide which modules they can use, and suspend them.
Mistakes here are expensive in a particular way. A half-created customer, a double charge or an
operator with too much reach all damage trust before any HR feature is used.

## Decision

### Operators are separate from customers

- Only Bloomonn staff create organisations. There is no self-service sign-up.
- The operator console is its own app, `apps/control-plane`, at `console.<base domain>`. The gateway
  serves `/v1/platform/*` on that address only and answers 404 everywhere else.
- Operators are rows in identity's `platform_operators`, with the role admin, billing or support. The
  service's database role can only read that table. Adding an operator needs the owner database role,
  through a command-line tool, so a flaw in the API cannot create one.
- Every operator permission needs a second factor in the current session.
- Work on one organisation runs in that organisation's tenant context with the actor
  `operator:<user id>`. It therefore passes the same row-level security as everything else and shows up
  in the customer's own audit log. Changes to plans go to `platform_audit_log`.
- Being an operator gives no access to any organisation's workspace. Security.md allows support access
  that is time-limited, approved and audited; until that is built, there is none at all.

### Setting up an organisation is a resumable job

The steps are: roles and owner, subscription, verification, activation, welcome email. Each is
idempotent and recorded in `provisioning_jobs`. A worker claims jobs with `SKIP LOCKED` and a lease, retries
with growing delays, and stops for a person after five failures or at once for errors that retrying
cannot fix. Retrying continues from the failed step. The organisation only opens once verification has
passed. Requests carry an idempotency key, so a double click creates one customer.

A workflow engine (Temporal) stays deferred: five steps in one service do not justify operating one.

### Billing lives in the tenancy service, with our own invoices

- Plans, prices, subscriptions, invoices and entitlements are ours. Stripe only collects money, through
  its hosted payment page. Another provider (Razorpay next) means one more `PaymentProvider`, not
  another billing model. Card details never reach Bloomonn.
- Money is stored as integer minor units and travels as text. There is no floating point.
- Issued invoices never change. They keep a copy of the billing details, tax and lines of that day. Numbers
  have no gaps and are never reused.
- Policy: invoices are issued in advance and due in 14 days. More seats or a dearer plan apply at once,
  charged for the whole days left. Fewer seats, a cheaper plan or another interval apply at renewal.
  There are no credits. Customers keep the price they agreed to when a plan's price changes.
- An overdue invoice marks the subscription overdue and nothing more. Suspending a customer is always a
  person's decision, and suspended time is never billed.
- Tax is a name and a rate that billing staff set per customer. Bloomonn does not decide tax.

### Entitlements

A plan switches on modules. An operator can add an exception for one organisation, with a reason and an
optional end date. The gateway refuses a module's routes without its entitlement (`RequireFeature`).
Security and administration features are never entitlements.

## Alternatives considered

- **Stripe Billing for subscriptions and invoices.** Less code, but it ties plans, proration and
  invoice numbering to one provider, while the plan is four providers across regions and bank transfer.
- **The console inside `apps/web`.** One build fewer, but operator screens and their code would be served to
  every customer, on addresses where customers' cookies live.
- **A separate billing service.** Provisioning, suspension and subscriptions change together; splitting them
  now would add distributed transactions. The code is separate inside the service, so it can move later.
- **Suspending automatically when an invoice is overdue.** Payroll and attendance stop for a whole company
  over what may be a slow bank transfer. Rejected.

## Consequences

- Seat numbers are agreed, not enforced, until People (Phase 3) has employees to count.
- Not built: deleting an organisation and its data, verifying custom domains, moving between cells, saved
  cards, PDF files (invoices print from the browser) and providers other than Stripe.
- Before charging anyone, the business must supply the registered issuer details, real plans and prices, Stripe
  keys, and an accountant's answer on GST, VAT and sales tax, including whether the invoice layout is
  enough for each country.
