'use client';

import { Alert, Badge, Button, Card, Field, StateView } from '@bloomonn/ui';
import { RefreshCw, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { PageHeader } from '@/components/page-header';
import { api, ApiError, can, type AuditEvent } from '@/lib/api';
import { useSession } from '@/lib/session';

type Verification = { valid: boolean; checkedCount: number; firstInvalidSeq: number | null };

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });

export default function AuditPage() {
  const { state } = useSession();
  const me = state.status === 'ready' ? state.me : undefined;
  const allowed = can(me, 'audit:read');

  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [nextPageToken, setNextPageToken] = useState<string | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState<ApiError>();
  const [loadingMore, setLoadingMore] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [prefix, setPrefix] = useState('');
  const [applied, setApplied] = useState('');
  const [verification, setVerification] = useState<Verification>();
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState<string>();

  const query = useCallback(
    (pageToken?: string) => {
      const params = new URLSearchParams({ pageSize: '50' });
      if (applied) params.set('eventTypePrefix', applied);
      if (pageToken) params.set('pageToken', pageToken);
      return api<{ events: AuditEvent[]; nextPageToken: string | null }>(
        `/v1/audit-events?${params}`,
      );
    },
    [applied],
  );

  useEffect(() => {
    if (!allowed) return;
    let cancelled = false;
    setStatus('loading');
    query()
      .then((reply) => {
        if (cancelled) return;
        setEvents(reply.events);
        setNextPageToken(reply.nextPageToken);
        setStatus('ready');
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof ApiError ? err : undefined);
        setStatus('error');
      });
    return () => {
      cancelled = true;
    };
  }, [allowed, query, attempt]);

  async function loadMore() {
    if (!nextPageToken) return;
    setLoadingMore(true);
    try {
      const reply = await query(nextPageToken);
      setEvents((current) => [...current, ...reply.events]);
      setNextPageToken(reply.nextPageToken);
    } catch (err) {
      setError(err instanceof ApiError ? err : undefined);
    } finally {
      setLoadingMore(false);
    }
  }

  async function verify() {
    setVerifying(true);
    setVerifyError(undefined);
    try {
      setVerification(await api<Verification>('/v1/audit-events/verification'));
    } catch (err) {
      setVerifyError(err instanceof ApiError ? err.message : 'Verification failed.');
    } finally {
      setVerifying(false);
    }
  }

  function applyFilter(event: FormEvent) {
    event.preventDefault();
    setApplied(prefix.trim().toLowerCase());
  }

  if (!allowed) {
    return (
      <StateView
        state="denied"
        titleAs="h1"
        title="You don't have access to the audit log"
        description={
          me?.stepUpRequired
            ? 'Verify with your second factor to use your administrator access.'
            : 'Ask an owner or administrator of this organisation if you need it.'
        }
      />
    );
  }

  return (
    <>
      <PageHeader
        title="Audit log"
        description="Every change in this organisation, newest first. Entries are chained by hash, so any edit or deletion shows up when the chain is verified."
        actions={
          <>
            <Button variant="ghost" onClick={() => setAttempt((n) => n + 1)}>
              <RefreshCw aria-hidden className="size-4" />
              Refresh
            </Button>
            <Button variant="secondary" onClick={verify} loading={verifying}>
              <ShieldCheck aria-hidden className="size-4" />
              Verify integrity
            </Button>
          </>
        }
      />
      <div aria-live="polite">
        {verification ? (
          <Alert
            tone={verification.valid ? 'success' : 'danger'}
            title={
              verification.valid ? 'The audit log is intact' : 'The audit log has been altered'
            }
            className="mb-6"
          >
            {verification.valid
              ? `All ${verification.checkedCount.toLocaleString()} entries match their hashes.`
              : `The chain breaks at entry ${verification.firstInvalidSeq ?? 'unknown'}. Report this to your security team.`}
          </Alert>
        ) : null}
        {verifyError ? (
          <Alert tone="danger" title="Could not verify" className="mb-6">
            {verifyError}
          </Alert>
        ) : null}
      </div>

      <form onSubmit={applyFilter} className="mb-4 flex flex-wrap items-end gap-3" role="search">
        <Field
          label="Event type starts with"
          placeholder="identity.membership"
          value={prefix}
          onChange={(e) => setPrefix(e.target.value)}
          pattern="[a-zA-Z0-9_.]*"
          className="w-72"
        />
        <Button type="submit" variant="secondary">
          Filter
        </Button>
        {applied ? (
          <Button
            variant="ghost"
            onClick={() => {
              setPrefix('');
              setApplied('');
            }}
          >
            Clear
          </Button>
        ) : null}
      </form>

      {status === 'loading' ? (
        <StateView state="loading" title="Loading audit entries" />
      ) : status === 'error' ? (
        <StateView
          state="error"
          title="Could not load the audit log"
          description={error?.message}
          action={<Button onClick={() => setAttempt((n) => n + 1)}>Try again</Button>}
        />
      ) : events.length === 0 ? (
        <StateView
          state="empty"
          title={applied ? 'No entries match this filter' : 'No audit entries yet'}
          description={
            applied
              ? 'Try a shorter prefix, such as "identity".'
              : 'Changes to this organisation will appear here.'
          }
        />
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Audit entries, newest first</caption>
            <thead className="border-b border-border bg-surface-muted text-xs font-semibold text-text-muted">
              <tr>
                <th scope="col" className="px-4 py-2.5">
                  #
                </th>
                <th scope="col" className="px-4 py-2.5">
                  When
                </th>
                <th scope="col" className="px-4 py-2.5">
                  Event
                </th>
                <th scope="col" className="px-4 py-2.5">
                  Actor
                </th>
                <th scope="col" className="px-4 py-2.5">
                  Reference
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {events.map((event) => (
                <tr key={event.eventId} className="align-top">
                  <td className="px-4 py-3 text-text-subtle">{event.seq}</td>
                  <td className="px-4 py-3 whitespace-nowrap text-text">
                    <time dateTime={event.occurredAt}>
                      {when.format(new Date(event.occurredAt))}
                    </time>
                  </td>
                  <td className="px-4 py-3">
                    <code className="font-mono text-xs text-text">{event.eventType}</code>
                  </td>
                  <td className="px-4 py-3">
                    <Badge>{event.actorType}</Badge>{' '}
                    <span className="font-mono text-xs text-text-muted">{event.actorId}</span>
                  </td>
                  <td
                    className="px-4 py-3 font-mono text-xs text-text-subtle"
                    title={`Hash ${event.hash}`}
                  >
                    {event.correlationId.slice(0, 12)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {nextPageToken && status === 'ready' ? (
        <div className="mt-4 flex justify-center">
          <Button variant="secondary" onClick={loadMore} loading={loadingMore}>
            Load older entries
          </Button>
        </div>
      ) : null}
    </>
  );
}
