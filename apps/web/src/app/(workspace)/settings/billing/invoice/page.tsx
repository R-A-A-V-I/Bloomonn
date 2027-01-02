'use client';

import { Alert, Button, StateView } from '@bloomonn/ui';
import {
  api,
  FormError,
  InvoiceDocument,
  useAction,
  useResource,
  type BillingOverview,
  type Invoice,
} from '@bloomonn/web-kit';
import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { can } from '@/lib/api';
import { useSession } from '@/lib/session';

const CONFIRMING_MS = 2_000;

function InvoiceView() {
  const { state } = useSession();
  const me = state.status === 'ready' ? state.me : undefined;
  const allowed = can(me, 'billing:read');
  const params = useSearchParams();
  const id = params.get('id') ?? '';
  const returned = params.get('payment');
  const invoice = useResource<{ invoice: Invoice }>(
    allowed && id ? `/v1/billing/invoices/${encodeURIComponent(id)}` : undefined,
    // Back from the payment page: the confirmation reaches us separately, usually within seconds.
    (data) => (returned === 'done' && data.invoice.status === 'open' ? CONFIRMING_MS : undefined),
  );
  const overview = useResource<BillingOverview>(allowed ? '/v1/billing' : undefined);
  const { busy, error, run } = useAction();

  if (!allowed) {
    return (
      <StateView
        state="denied"
        titleAs="h1"
        title="You don't have access to invoices"
        description="Only owners of this organisation see its invoices."
      />
    );
  }
  if (!id || (invoice.status === 'error' && [400, 404].includes(invoice.error.status))) {
    return (
      <StateView
        state="empty"
        titleAs="h1"
        title="This invoice doesn't exist"
        action={
          <Button asChild>
            <Link href="/settings/billing">All invoices</Link>
          </Button>
        }
      />
    );
  }
  if (invoice.status === 'loading') {
    return <StateView state="loading" title="Loading the invoice" titleAs="h1" />;
  }
  if (invoice.status === 'error') {
    return (
      <StateView
        state="error"
        titleAs="h1"
        title="Could not load the invoice"
        description={invoice.error.message}
        action={<Button onClick={invoice.reload}>Try again</Button>}
      />
    );
  }

  const data = invoice.data.invoice;
  const online = overview.status === 'ready' && overview.data.onlinePaymentsEnabled;
  const payable = data.status === 'open' && can(me, 'billing:manage');

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4">
      <h1 className="sr-only">Invoice {data.number}</h1>
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Button asChild variant="ghost" size="sm">
          <Link href="/settings/billing">
            <ArrowLeft aria-hidden className="size-4" />
            All invoices
          </Link>
        </Button>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => window.print()}>
            <Printer aria-hidden className="size-4" />
            Print or save as PDF
          </Button>
          {payable && online && returned !== 'done' ? (
            <Button
              loading={busy}
              onClick={() =>
                void run(async () => {
                  const { url } = await api<{ url: string }>(
                    `/v1/billing/invoices/${data.invoiceId}/checkout`,
                    { method: 'POST', body: {} },
                  );
                  window.location.assign(url);
                })
              }
            >
              Pay online
            </Button>
          ) : null}
        </div>
      </div>
      <div aria-live="polite" className="flex flex-col gap-3 print:hidden">
        {returned === 'done' && data.status === 'open' ? (
          <Alert tone="info" title="Confirming your payment">
            This usually takes a few seconds. You don&apos;t need to pay again.
          </Alert>
        ) : null}
        {returned === 'done' && data.status === 'paid' ? (
          <Alert tone="success" title="Payment received. Thank you." />
        ) : null}
        {returned === 'cancelled' && data.status === 'open' ? (
          <Alert tone="warning" title="The payment was not completed">
            Nothing was charged. You can try again when you are ready.
          </Alert>
        ) : null}
        {payable && overview.status === 'ready' && overview.data.transferInstructions ? (
          <Alert tone="info" title="Pay by bank transfer">
            <p>{overview.data.transferInstructions}</p>
            <p>
              Use {data.number} as the reference. We mark the invoice as paid when the transfer
              arrives.
            </p>
          </Alert>
        ) : payable && overview.status === 'ready' && !online ? (
          <Alert tone="info" title="To pay this invoice, contact Bloomonn">
            Mention invoice {data.number}. Online payment is not available yet.
          </Alert>
        ) : null}
        <FormError error={error} title="Could not open the payment page" />
      </div>
      <InvoiceDocument invoice={data} />
    </div>
  );
}

export default function InvoicePage() {
  return (
    <Suspense>
      <InvoiceView />
    </Suspense>
  );
}
