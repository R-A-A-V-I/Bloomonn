'use client';

import { Alert, Button, StateView } from '@bloomonn/ui';
import {
  api,
  billingDate,
  InvoiceTable,
  PageHeader,
  useAction,
  useResource,
  type BillingOverview,
} from '@bloomonn/web-kit';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { ModuleExceptions } from '@/components/module-exceptions';
import { ProvisioningCard } from '@/components/provisioning-card';
import { ReasonDialog } from '@/components/reason-dialog';
import { TenantBadge } from '@/components/status';
import { TenantBilling } from '@/components/tenant-billing';
import { useCan } from '@/lib/operator';
import type { TenantDetail } from '@/lib/types';

const PROGRESS_MS = 1_500;

function Organisation() {
  const can = useCan();
  const id = useSearchParams().get('id') ?? '';
  const base = `/v1/platform/tenants/${encodeURIComponent(id)}`;
  const detail = useResource<TenantDetail>(id ? base : undefined, (data) =>
    data.provisioning?.status === 'running' ? PROGRESS_MS : undefined,
  );
  const ready = detail.status === 'ready' ? detail.data : undefined;
  const settled = ready && ready.provisioning?.status !== 'running';
  const billing = useResource<BillingOverview>(settled ? `${base}/billing` : undefined);
  const [dialog, setDialog] = useState<'suspend' | 'reactivate'>();
  const [notice, setNotice] = useState('');
  const [changes, setChanges] = useState(0);
  const welcome = useAction();

  if (!id || (detail.status === 'error' && [400, 404].includes(detail.error.status))) {
    return (
      <StateView
        state="empty"
        titleAs="h1"
        title="This organisation doesn't exist"
        action={
          <Button asChild>
            <Link href="/">All organisations</Link>
          </Button>
        }
      />
    );
  }
  if (detail.status === 'loading') {
    return <StateView state="loading" title="Loading the organisation" titleAs="h1" />;
  }
  if (detail.status === 'error') {
    return (
      <StateView
        state="error"
        titleAs="h1"
        title="Could not load the organisation"
        description={detail.error.message}
        action={<Button onClick={detail.reload}>Try again</Button>}
      />
    );
  }

  const { tenant, provisioning, url, overrides, statusReason, createdAt } = detail.data;
  const manage = can('platform_tenant:manage');
  const manageBilling = can('platform_billing:manage');
  const changed = (text: string) => {
    setNotice(text);
    setChanges((n) => n + 1);
    detail.reload();
    billing.reload();
  };

  return (
    <>
      <PageHeader
        title={tenant.displayName}
        description={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <TenantBadge tenant={tenant} provisioning={provisioning?.status ?? null} />
            <a
              href={url}
              target="_blank"
              rel="noreferrer"
              className="text-primary underline-offset-2 hover:underline"
            >
              {url.replace(/^https?:\/\//, '')}
            </a>
            <span>Created {billingDate(createdAt)}</span>
          </span>
        }
        actions={
          manage ? (
            <>
              {tenant.status === 'active' && provisioning ? (
                <Button
                  variant="secondary"
                  loading={welcome.busy}
                  onClick={() =>
                    void welcome.run(async () => {
                      await api(`${base}/owner-welcome`, { method: 'POST', body: {} });
                      setNotice(`Welcome email sent to ${provisioning.ownerEmail}`);
                    })
                  }
                >
                  Resend welcome email
                </Button>
              ) : null}
              {tenant.status === 'active' ? (
                <Button variant="danger" onClick={() => setDialog('suspend')}>
                  Suspend
                </Button>
              ) : null}
              {tenant.status === 'suspended' ? (
                <Button onClick={() => setDialog('reactivate')}>Reactivate</Button>
              ) : null}
            </>
          ) : null
        }
      />
      <div aria-live="polite" className="mb-6 flex flex-col gap-3 empty:hidden">
        {notice ? <Alert tone="success" title={notice} /> : null}
        {welcome.error ? (
          <Alert tone="danger" title="The welcome email was not sent">
            {welcome.error.message}
          </Alert>
        ) : null}
        {tenant.status === 'suspended' ? (
          <Alert tone="warning" title="Suspended: nobody in this organisation can sign in">
            Reason: {statusReason}
          </Alert>
        ) : null}
      </div>
      <div className="flex flex-col gap-6">
        {provisioning && provisioning.status !== 'succeeded' ? (
          <ProvisioningCard
            base={base}
            provisioning={provisioning}
            canManage={manage}
            onChanged={detail.reload}
          />
        ) : null}
        {!settled ? null : billing.status === 'loading' ? (
          <StateView state="loading" title="Loading billing" />
        ) : billing.status === 'error' ? (
          <StateView
            state="error"
            title="Could not load billing"
            description={billing.error.message}
            action={<Button onClick={billing.reload}>Try again</Button>}
          />
        ) : (
          <>
            <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
              <TenantBilling
                base={base}
                overview={billing.data}
                canManage={manageBilling}
                onChanged={() => changed('The subscription is updated')}
              />
              <ModuleExceptions
                base={base}
                keys={billing.data.entitlementKeys}
                overrides={overrides}
                canManage={manageBilling}
                onChanged={() => changed('Modules are updated')}
              />
            </div>
            <section>
              <h2 className="mb-3 text-md font-semibold text-text">Invoices</h2>
              <InvoiceTable
                key={changes}
                base={`${base}/billing`}
                hrefOf={(invoice) =>
                  `/organisations/invoice?id=${tenant.tenantId}&invoice=${invoice}`
                }
              />
            </section>
          </>
        )}
      </div>
      {dialog ? (
        <ReasonDialog
          title={`${dialog === 'suspend' ? 'Suspend' : 'Reactivate'} ${tenant.displayName}?`}
          description={
            dialog === 'suspend'
              ? 'Everyone loses access within moments. Nothing is deleted, and time suspended is not billed.'
              : 'Everyone can sign in again. If the paid period ran out meanwhile, a new one starts today.'
          }
          confirm={dialog === 'suspend' ? 'Suspend organisation' : 'Reactivate organisation'}
          danger={dialog === 'suspend'}
          onClose={() => setDialog(undefined)}
          onConfirm={async (reason) => {
            await api(`${base}/${dialog === 'suspend' ? 'suspension' : 'reactivation'}`, {
              method: 'POST',
              body: { reason },
            });
            setDialog(undefined);
            changed(
              dialog === 'suspend'
                ? 'The organisation is suspended'
                : 'The organisation is active again',
            );
          }}
        />
      ) : null}
    </>
  );
}

export default function OrganisationPage() {
  return (
    <Suspense>
      <Organisation />
    </Suspense>
  );
}
