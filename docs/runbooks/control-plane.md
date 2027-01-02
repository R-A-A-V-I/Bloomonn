# Runbook: customers, subscriptions and billing

How to run Bloomonn's operator console and what to do when something in it goes wrong. Design and
policy: [ADR-0012](../adr/0012-control-plane-and-billing.md).

## Try it locally

Start the local stack with the demo ([web app runbook](web-app.md)), then open
http://console.bloomonn.localhost:3100 and sign in as `operator@bloomonn.example`. The code arrives in Mailpit
(http://127.0.0.1:8025). Add an authenticator app when asked. The demo plans and prices are made up.

1. Create an organisation under **Organisations**. Set-up finishes in a few seconds.
2. Open the welcome email in Mailpit and sign in as the owner at the organisation's address.
3. As the owner, open **Plan and billing** and add seats. An invoice is issued.
4. In the console, open that invoice and record a bank transfer.
5. Suspend the organisation and watch the owner lose access. Reactivate it.

`apps/web/e2e/control-plane.spec.ts` does the same in CI.

## Operators

Only someone with the identity database's owner credentials can add or remove an operator.

```sh
cd services/identity     # with MIGRATIONS_DATABASE_URL set
node dist/operator-cli.js --email person@company.com --name "Full Name" --role support --by "your name"
node dist/operator-cli.js --email person@company.com --disable --by "your name"
```

| Role      | Can do                                                                          |
| --------- | ------------------------------------------------------------------------------- |
| `support` | See organisations, subscriptions and invoices                                   |
| `billing` | The above, and change subscriptions, tax, module exceptions, payments and voids |
| `admin`   | Everything, including creating and suspending organisations and setting plans   |

Disabling takes effect on the person's next request and ends their sessions. Someone who lost their
authenticator and backup codes needs their second factor reset by a database administrator.

## Settings

All are in `services/tenancy-billing/.env.example`. Production needs real values for:

| Setting                                           | Notes                                                                                                |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `BILLING_ISSUER_NAME`, `_ADDRESS`, `_TAX_ID`      | Printed on invoices. Changing them affects new invoices only                                         |
| `BILLING_TRANSFER_INSTRUCTIONS`                   | Bank details shown with open invoices. Empty hides them                                              |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`      | Set both or neither. Without them, people see no online payment. Test keys are refused in production |
| `EMAIL_TRANSPORT`, `EMAIL_FROM`, `RESEND_API_KEY` | Welcome and invoice emails                                                                           |

The edge must serve `apps/control-plane/out` at `console.<base domain>` with the same rules as the web app.
Limiting that address to the office network or a VPN is recommended as well.

### Connecting Stripe

1. In Stripe, add a webhook endpoint for `https://<base domain>/v1/webhooks/stripe` with the events
   `checkout.session.completed` and `checkout.session.async_payment_succeeded`.
2. Set both Stripe settings and restart the tenancy service.
3. With test keys, pay one invoice and confirm it turns to Paid. This has not been done yet: the tests
   use signed sample events, not Stripe itself.

## When something goes wrong

**Set-up failed.** The organisation's page shows the failed step and the reason. Fix the cause (usually the
identity service or email), then choose **Try again**. Finished steps are not repeated. The log line is
`provisioning failed` with the tenant id. An address stays reserved by a failed set-up.

**The owner did not get the welcome email.** Use **Resend welcome email**. Check the Resend dashboard for bounces.

**A customer paid but the invoice is open.** Check the webhook's deliveries in Stripe. Stripe keeps retrying and
repeated deliveries are harmless, so resend the event once the cause is fixed. Do not record a manual
payment for money that came through Stripe.

**`payment received for an invoice that was not open for this amount; refund it`.** The customer paid
twice, or paid after the invoice was voided. The payment appears on the invoice as needing a refund. Refund it in Stripe.

**`billing clock failed`.** One organisation's renewal, overdue check or invoice email failed; others are
unaffected, and it is tried again at the next interval. Invoice emails stop after eight attempts. The customer
still sees the invoice under **Plan and billing**.

**The service was down over a renewal date.** Nothing to do. Renewals run when it returns, dated from the period's own
start, and each period is invoiced once.

**An invoice is wrong.** Void it with a reason. Issued invoices can't be edited. Correct the cause before
the next one is issued.

**A customer must be stopped at once.** Suspend them. The gateway keeps an organisation's status for a short time,
so allow up to a minute on other gateway instances.

## Checks worth alerting on

- Jobs that need a person: `SELECT count(*) FROM provisioning_jobs WHERE status = 'failed'`.
- The three log messages above, and `outbox event failed permanently`.

## Rolling back the release

Deploy the previous version of the services and apps first, then run the down migrations: one step in identity,
two in tenancy (`bloomonn-migrate down --steps N`). **This deletes plans, subscriptions, invoices and
payments for good.** Once a real invoice exists, roll forward instead. Invoices usually have to be kept by law.
