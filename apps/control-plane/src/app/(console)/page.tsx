'use client';

import { Alert, Badge, Button, Card, Field, SelectField, StateView } from '@bloomonn/ui';
import { billingDate, PageHeader, seatsText, SubscriptionBadge, usePages } from '@bloomonn/web-kit';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { TenantBadge } from '@/components/status';
import { useCan } from '@/lib/operator';
import type { TenantListItem } from '@/lib/types';

const HEADINGS = ['Organisation', 'Status', 'Plan', 'Seats', 'Billing', 'Created'];

export default function OrganisationsPage() {
  const can = useCan();
  const [typed, setTyped] = useState('');
  const [filter, setFilter] = useState({ search: '', status: '' });
  const params = new URLSearchParams({ pageSize: '50' });
  if (filter.search) params.set('search', filter.search);
  if (filter.status) params.set('status', filter.status);
  const pages = usePages<TenantListItem>(`/v1/platform/tenants?${params}`, 'tenants');
  const filtered = Boolean(filter.search || filter.status);

  const create = can('platform_tenant:manage') ? (
    <Button asChild>
      <Link href="/organisations/new">
        <Plus aria-hidden className="size-4" />
        New organisation
      </Link>
    </Button>
  ) : null;

  function search(event: FormEvent) {
    event.preventDefault();
    setFilter((current) => ({ ...current, search: typed.trim() }));
  }

  return (
    <>
      <PageHeader
        title="Organisations"
        description="Every customer, newest first."
        actions={create}
      />
      <form onSubmit={search} role="search" className="mb-4 flex flex-wrap items-end gap-3">
        <Field
          label="Name or address"
          type="search"
          value={typed}
          maxLength={100}
          onChange={(e) => setTyped(e.target.value)}
          className="w-64"
        />
        <SelectField
          label="Status"
          value={filter.status}
          onChange={(e) => setFilter((current) => ({ ...current, status: e.target.value }))}
          className="w-44"
        >
          <option value="">Any</option>
          <option value="provisioning">Being set up</option>
          <option value="active">Active</option>
          <option value="suspended">Suspended</option>
        </SelectField>
        <Button type="submit" variant="secondary">
          Search
        </Button>
        {filtered ? (
          <Button
            variant="ghost"
            onClick={() => {
              setTyped('');
              setFilter({ search: '', status: '' });
            }}
          >
            Clear
          </Button>
        ) : null}
      </form>

      {pages.status === 'loading' ? (
        <StateView state="loading" title="Loading organisations" />
      ) : pages.status === 'error' ? (
        <StateView
          state="error"
          title="Could not load the organisations"
          description={pages.error?.message}
          action={<Button onClick={pages.reload}>Try again</Button>}
        />
      ) : pages.items.length === 0 ? (
        <StateView
          state="empty"
          title={filtered ? 'No organisation matches' : 'No organisations yet'}
          description={
            filtered
              ? 'Search by the start of the address, or any part of the name.'
              : 'Create a plan first, then set up your first customer.'
          }
          action={filtered ? null : create}
        />
      ) : (
        <Card className="overflow-x-auto" tabIndex={0} role="region" aria-label="Organisations">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Organisations, newest first</caption>
            <thead className="border-b border-border bg-surface-muted text-xs font-semibold text-text-muted">
              <tr>
                {HEADINGS.map((heading) => (
                  <th key={heading} scope="col" className="px-4 py-2.5">
                    {heading}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {pages.items.map((item) => (
                <tr key={item.tenant.tenantId}>
                  <td className="px-4 py-3">
                    <Link
                      href={`/organisations/view?id=${item.tenant.tenantId}`}
                      className="font-semibold text-primary underline-offset-2 hover:underline"
                    >
                      {item.tenant.displayName}
                    </Link>
                    <span className="block text-xs text-text-muted">{item.tenant.slug}</span>
                  </td>
                  <td className="px-4 py-3">
                    <TenantBadge tenant={item.tenant} provisioning={item.provisioningStatus} />
                  </td>
                  <td className="px-4 py-3">{item.planName || 'None'}</td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    {item.seats ? seatsText(item.seats) : ''}
                  </td>
                  <td className="px-4 py-3">
                    <span className="flex flex-wrap gap-1">
                      {item.subscriptionStatus ? (
                        <SubscriptionBadge status={item.subscriptionStatus} />
                      ) : null}
                      {item.overdueInvoices > 0 && item.subscriptionStatus !== 'past_due' ? (
                        <Badge tone="danger">{item.overdueInvoices} overdue</Badge>
                      ) : null}
                    </span>
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">{billingDate(item.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {pages.status === 'ready' && pages.error ? (
        <Alert tone="danger" title="Could not load more" className="mt-4">
          {pages.error.message}
        </Alert>
      ) : null}
      {pages.hasMore && pages.status === 'ready' ? (
        <div className="mt-4 flex justify-center">
          <Button variant="secondary" onClick={pages.loadMore} loading={pages.loadingMore}>
            Load more
          </Button>
        </div>
      ) : null}
    </>
  );
}
