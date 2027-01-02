import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { sql, type Database } from '@bloomonn/db';
import type { EmailSender } from '@bloomonn/email';
import type { Logger } from '@bloomonn/observability';
import { runWithTenantContext } from '@bloomonn/tenant-context';
import { billing, readAcrossTenants } from './billing.repository.js';
import type { BillingService } from './billing.service.js';
import { tenantOrigin, type TenancyConfig } from './config.js';
import { invoiceEmail } from './email.js';

const BATCH = 50;
const MAX_EMAIL_ATTEMPTS = 8;

const tenantRow = z.object({ tenant_id: z.string() });
const unsentRow = z.object({
  tenant_id: z.string(),
  invoice_id: z.string(),
  slug: z.string(),
  display_name: z.string(),
});

/**
 * Everything in billing that happens because time passed: trials end, periods renew, invoices fall
 * overdue and invoice emails go out. Finds due tenants across the cell with a read-only look, then
 * does each one in its own tenant transaction that checks again under a lock, so several replicas
 * can run it. One tenant's failure never stops the others.
 *
 * Suspended organisations are left alone: no renewals and no emails until they are reactivated.
 */
export class BillingClock {
  constructor(
    private readonly db: Database,
    private readonly service: BillingService,
    private readonly email: EmailSender,
    private readonly config: TenancyConfig,
    private readonly logger: Logger,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** True when a full batch was found, so there may be more to do at once. */
  async tick(): Promise<boolean> {
    const renewed = await this.renewDue();
    const overdue = await this.markOverdue();
    const sent = await this.sendInvoices();
    return renewed || overdue || sent;
  }

  private async renewDue(): Promise<boolean> {
    const rows = await readAcrossTenants(this.db, (tx) =>
      tx.many(
        tenantRow,
        sql`SELECT s.tenant_id::text FROM subscriptions s JOIN tenants t ON t.tenant_id = s.tenant_id
             WHERE s.next_action_at <= ${this.now()} AND t.status = 'active' AND t.cell_id = ${this.config.CELL_ID}
             ORDER BY s.next_action_at LIMIT ${BATCH}`,
      ),
    );
    return this.each(rows, 'renewal', async () => {
      await this.service.advance();
    });
  }

  private async markOverdue(): Promise<boolean> {
    const rows = await readAcrossTenants(this.db, (tx) =>
      tx.many(
        tenantRow,
        sql`SELECT s.tenant_id::text FROM subscriptions s JOIN tenants t ON t.tenant_id = s.tenant_id
             WHERE s.status = 'active' AND t.status = 'active' AND t.cell_id = ${this.config.CELL_ID}
               AND EXISTS (SELECT 1 FROM invoices i
                            WHERE i.tenant_id = s.tenant_id AND i.status = 'open' AND i.due_at < ${this.now()})
             LIMIT ${BATCH}`,
      ),
    );
    return this.each(rows, 'overdue check', () => this.service.markPastDue());
  }

  private async sendInvoices(): Promise<boolean> {
    const rows = await readAcrossTenants(this.db, (tx) =>
      tx.many(
        unsentRow,
        sql`SELECT i.tenant_id::text, i.invoice_id::text, t.slug, t.display_name
              FROM invoices i JOIN tenants t ON t.tenant_id = i.tenant_id
             WHERE i.emailed_at IS NULL AND i.next_email_at <= ${this.now()} AND i.status = 'open'
               AND t.status = 'active' AND t.cell_id = ${this.config.CELL_ID}
             ORDER BY i.next_email_at LIMIT ${BATCH}`,
      ),
    );
    return this.each(rows, 'invoice email', async (row) => {
      // Claimed before sending, with the next attempt already set, so a crash only delays it.
      const claimed = await this.db.withTenantTransaction(async (tx) => {
        const count = await tx.execute(sql`
          UPDATE invoices
             SET email_attempts = email_attempts + 1,
                 next_email_at = CASE WHEN email_attempts + 1 >= ${MAX_EMAIL_ATTEMPTS} THEN NULL
                   ELSE ${this.now()}::timestamptz + make_interval(mins => (5 * power(2, email_attempts))::int) END
           WHERE tenant_id = ${row.tenant_id} AND invoice_id = ${row.invoice_id}
             AND emailed_at IS NULL AND next_email_at <= ${this.now()}`);
        return count === 1 ? billing.invoice(tx, row.invoice_id) : undefined;
      });
      if (!claimed) return;
      const url = `${tenantOrigin(this.config, row.slug)}/settings/billing/invoice?id=${row.invoice_id}`;
      await this.email.send(invoiceEmail(claimed, row.display_name, url));
      await this.db.withTenantTransaction((tx) =>
        tx.execute(sql`UPDATE invoices SET emailed_at = ${this.now()}
                        WHERE tenant_id = ${row.tenant_id} AND invoice_id = ${row.invoice_id}`),
      );
    });
  }

  private async each<R extends { tenant_id: string }>(
    rows: readonly R[],
    task: string,
    run: (row: R) => Promise<void>,
  ): Promise<boolean> {
    let succeeded = 0;
    for (const row of rows) {
      try {
        await runWithTenantContext(
          {
            tenantId: row.tenant_id,
            cellId: this.config.CELL_ID,
            actor: { type: 'system', id: 'billing-clock' },
            correlationId: randomUUID(),
          },
          () => run(row),
        );
        succeeded += 1;
      } catch (error) {
        this.logger.error({ err: error, tenantId: row.tenant_id, task }, 'billing clock failed');
      }
    }
    // Without progress, wait for the next interval instead of spinning on the same failures.
    return rows.length === BATCH && succeeded > 0;
  }
}
