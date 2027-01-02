#!/usr/bin/env node
/**
 * node dist/demo-billing.js --trial <tenantId> --paying <tenantId>
 *
 * For the local demo only: adds made-up plans, clearly named "Demo", then puts one organisation on
 * a trial and bills the other. It goes through the service's own code, so the rules are the real
 * ones. Safe to run again. Refused when NODE_ENV=production; real plans are entered in the console.
 */
import { parseArgs } from 'node:util';
import { ENTITLEMENT_KEYS } from '@bloomonn/contracts';
import { createLogger } from '@bloomonn/observability';
import { loadConfig } from '@bloomonn/service-kit';
import { runWithTenantContext } from '@bloomonn/tenant-context';
import { z } from 'zod';
import { sql } from '@bloomonn/db';
import { createDatabase } from './app.module.js';
import { billing, type PlanRow } from './billing.repository.js';
import { BillingService } from './billing.service.js';
import { SERVICE_NAME, tenancyEnvSchema } from './config.js';

const PLANS: PlanRow[] = [
  {
    plan_key: 'demo_core',
    name: 'Demo Core',
    description: 'Made-up plan and prices for local testing.',
    status: 'active',
    min_seats: 5,
    prices: [
      { currency: 'INR', interval: 'month', unit_amount_minor: 10_000n },
      { currency: 'INR', interval: 'year', unit_amount_minor: 100_000n },
      { currency: 'EUR', interval: 'month', unit_amount_minor: 200n },
    ],
    entitlement_keys: [
      'module.attendance',
      'module.documents',
      'module.leave',
      'module.organization',
      'module.people',
    ],
  },
  {
    plan_key: 'demo_complete',
    name: 'Demo Complete',
    description: 'Every module, with made-up prices for local testing.',
    status: 'active',
    min_seats: 5,
    prices: [
      { currency: 'INR', interval: 'month', unit_amount_minor: 25_000n },
      { currency: 'INR', interval: 'year', unit_amount_minor: 250_000n },
      { currency: 'EUR', interval: 'month', unit_amount_minor: 500n },
    ],
    entitlement_keys: [...ENTITLEMENT_KEYS].sort(),
  },
];

if (process.env['NODE_ENV'] === 'production') {
  process.stderr.write('The demo tool is not for production.\n');
  process.exit(2);
}
const { values } = parseArgs({
  options: { trial: { type: 'string' }, paying: { type: 'string' } },
});
const tenantId = z.uuid();
const organisations = [
  { id: tenantId.parse(values.trial), planKey: 'demo_complete', currency: 'INR', trialDays: 30 },
  { id: tenantId.parse(values.paying), planKey: 'demo_core', currency: 'EUR', trialDays: 0 },
];

const config = loadConfig(tenancyEnvSchema);
const db = createDatabase(config);
const service = new BillingService(
  db,
  {
    cellId: config.CELL_ID,
    issuer: {
      name: config.BILLING_ISSUER_NAME,
      address: config.BILLING_ISSUER_ADDRESS,
      taxId: config.BILLING_ISSUER_TAX_ID,
    },
    invoicePrefix: config.BILLING_INVOICE_PREFIX,
    paymentTermsDays: config.BILLING_PAYMENT_TERMS_DAYS,
  },
  undefined,
  createLogger({ service: SERVICE_NAME, level: 'warn' }),
);
try {
  await db.withPlatformTransaction(async (tx) => {
    for (const plan of PLANS) {
      if (!(await billing.findPlan(tx, plan.plan_key))) await billing.savePlan(tx, plan);
    }
  });
  for (const organisation of organisations) {
    await runWithTenantContext(
      {
        tenantId: organisation.id,
        cellId: config.CELL_ID,
        actor: { type: 'service', id: 'local-demo' },
        correlationId: 'local-demo',
      },
      () =>
        db.withTenantTransaction(async (tx) => {
          if (await billing.subscription(tx)) return;
          const choice = {
            planKey: organisation.planKey,
            currency: organisation.currency,
            interval: 'month' as const,
            seats: 25,
          };
          const { unitAmount } = await service.priceFor(tx, choice);
          const tenant = await tx.one(
            z.object({ display_name: z.string() }),
            sql`SELECT display_name FROM tenants WHERE tenant_id = ${organisation.id}`,
          );
          await billing.createAccount(tx, {
            legalName: tenant.display_name,
            email: 'accounts@demo.example',
            country: organisation.currency === 'INR' ? 'IN' : 'DE',
          });
          await service.createSubscription(tx, {
            ...choice,
            unitAmount,
            trialDays: organisation.trialDays,
          });
        }),
    );
  }
  process.stdout.write('demo plans and subscriptions are in place\n');
} finally {
  await db.close();
}
