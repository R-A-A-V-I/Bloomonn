'use client';

import { Alert, Button, Dialog, Field, StateView } from '@bloomonn/ui';
import {
  api,
  fieldError,
  FormError,
  InvoiceDocument,
  money,
  useAction,
  useResource,
  type Invoice,
} from '@bloomonn/web-kit';
import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { ReasonDialog } from '@/components/reason-dialog';
import { useCan } from '@/lib/operator';

function InvoiceView() {
  const can = useCan();
  const params = useSearchParams();
  const tenantId = params.get('id') ?? '';
  const invoiceId = params.get('invoice') ?? '';
  const back = `/organisations/view?id=${encodeURIComponent(tenantId)}`;
  const path = `/v1/platform/tenants/${encodeURIComponent(tenantId)}/billing/invoices/${encodeURIComponent(invoiceId)}`;
  const resource = useResource<{ invoice: Invoice }>(tenantId && invoiceId ? path : undefined);
  const [dialog, setDialog] = useState<'payment' | 'void'>();
  const [notice, setNotice] = useState('');

  if (
    !tenantId ||
    !invoiceId ||
    (resource.status === 'error' && [400, 404].includes(resource.error.status))
  ) {
    return (
      <StateView
        state="empty"
        titleAs="h1"
        title="This invoice doesn't exist"
        action={
          <Button asChild>
            <Link href="/">All organisations</Link>
          </Button>
        }
      />
    );
  }
  if (resource.status === 'loading') {
    return <StateView state="loading" title="Loading the invoice" titleAs="h1" />;
  }
  if (resource.status === 'error') {
    return (
      <StateView
        state="error"
        titleAs="h1"
        title="Could not load the invoice"
        description={resource.error.message}
        action={<Button onClick={resource.reload}>Try again</Button>}
      />
    );
  }
  const { invoice } = resource.data;
  const open = invoice.status === 'open' && can('platform_billing:manage');
  const done = (text: string) => {
    setDialog(undefined);
    setNotice(text);
    resource.reload();
  };

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4">
      <h1 className="sr-only">Invoice {invoice.number}</h1>
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Button asChild variant="ghost" size="sm">
          <Link href={back}>
            <ArrowLeft aria-hidden className="size-4" />
            Back to the organisation
          </Link>
        </Button>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => window.print()}>
            <Printer aria-hidden className="size-4" />
            Print
          </Button>
          {open ? (
            <>
              <Button variant="secondary" onClick={() => setDialog('void')}>
                Void
              </Button>
              <Button onClick={() => setDialog('payment')}>Record bank transfer</Button>
            </>
          ) : null}
        </div>
      </div>
      <div aria-live="polite" className="print:hidden">
        {notice ? <Alert tone="success" title={notice} /> : null}
      </div>
      <InvoiceDocument invoice={invoice} />
      {dialog === 'payment' ? (
        <PaymentDialog
          path={path}
          invoice={invoice}
          onClose={() => setDialog(undefined)}
          onSaved={() => done('Payment recorded. The invoice is paid.')}
        />
      ) : null}
      {dialog === 'void' ? (
        <ReasonDialog
          title={`Void ${invoice.number}?`}
          description="The customer no longer owes it. This can't be undone, and the number is not used again."
          confirm="Void invoice"
          danger
          onClose={() => setDialog(undefined)}
          onConfirm={async (reason) => {
            await api(`${path}/void`, { method: 'POST', body: { reason } });
            done('The invoice is void');
          }}
        />
      ) : null}
    </div>
  );
}

function PaymentDialog({
  path,
  invoice,
  onClose,
  onSaved,
}: {
  path: string;
  invoice: Invoice;
  onClose: () => void;
  onSaved: () => void;
}) {
  const today = new Date().toISOString().slice(0, 10);
  const [reference, setReference] = useState('');
  const [date, setDate] = useState(today);
  const { busy, error, run } = useAction();
  return (
    <Dialog
      open
      onClose={onClose}
      title="Record a bank transfer"
      description={`Only when exactly ${money(invoice.totalMinor, invoice.currency)} has arrived in the bank account.`}
    >
      <form
        noValidate
        className="flex flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          void run(async () => {
            await api(`${path}/payments`, {
              method: 'POST',
              body: {
                reference,
                amountMinor: invoice.totalMinor,
                receivedAt: `${date || today}T00:00:00Z`,
              },
            });
            onSaved();
          });
        }}
      >
        <Field
          label="Bank reference"
          value={reference}
          maxLength={100}
          onChange={(e) => setReference(e.target.value)}
          error={fieldError(error, 'reference')}
        />
        <Field
          label="Received on"
          type="date"
          max={today}
          value={date}
          onChange={(e) => setDate(e.target.value)}
          error={fieldError(error, 'receivedAt')}
        />
        <FormError
          error={error}
          title="Could not record the payment"
          shown={['reference', 'receivedAt']}
        />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={busy}>
            Record {money(invoice.totalMinor, invoice.currency)}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export default function InvoicePage() {
  return (
    <Suspense>
      <InvoiceView />
    </Suspense>
  );
}
