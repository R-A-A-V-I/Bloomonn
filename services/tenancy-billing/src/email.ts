import { emailButton, emailLayout, escapeHtml, type EmailMessage } from '@bloomonn/email';
import { formatDateTime, formatMoney } from '@bloomonn/i18n';
import type { InvoiceRow } from './billing.repository.js';

/** Tells the billing contact about a new invoice. The link needs sign-in; nothing is attached. */
export function invoiceEmail(
  invoice: InvoiceRow,
  organisation: string,
  invoiceUrl: string,
): EmailMessage {
  const locale = invoice.currency === 'INR' ? 'en-IN' : 'en-GB';
  const total = formatMoney(invoice.total_minor, invoice.currency, locale);
  const due = formatDateTime(invoice.due_at, 'UTC', locale, 'date');
  return {
    to: invoice.bill_to.billing_email,
    subject: `Invoice ${invoice.number} for ${organisation}: ${total} due ${due}`,
    text: `${invoice.issuer.name} issued invoice ${invoice.number} to ${invoice.bill_to.legal_name}.\n\nTotal: ${total}\nDue: ${due}\n\nView it: ${invoiceUrl}`,
    html: emailLayout(
      `Invoice ${escapeHtml(invoice.number)}`,
      `<p style="margin:0 0 16px">${escapeHtml(invoice.issuer.name)} issued this invoice to ${escapeHtml(invoice.bill_to.legal_name)}.</p>
<p style="margin:0 0 16px"><strong>${escapeHtml(total)}</strong>, due ${escapeHtml(due)}.</p>
${emailButton(invoiceUrl, 'View invoice')}`,
    ),
  };
}
