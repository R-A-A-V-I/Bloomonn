'use client';

import { ENTITLEMENT_KEYS } from '@bloomonn/contracts/catalogue';
import { Badge, Button, Card, Dialog, Field, SelectField } from '@bloomonn/ui';
import {
  api,
  billingDate,
  fieldError,
  FormError,
  ModuleList,
  moduleName,
  useAction,
} from '@bloomonn/web-kit';
import { useState, type FormEvent } from 'react';
import type { Override } from '@/lib/types';

const SHOWN = ['entitlementKey', 'reason', 'expiresAt'];

/** What the organisation can use, and where that differs from its plan. */
export function ModuleExceptions({
  base,
  keys,
  overrides,
  canManage,
  onChanged,
}: {
  base: string;
  keys: readonly string[];
  overrides: readonly Override[];
  canManage: boolean;
  onChanged: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const { busy, error, run } = useAction();
  return (
    <Card className="p-6">
      <div className="flex items-start justify-between gap-4">
        <h2 className="text-md font-semibold text-text">Modules in use</h2>
        {canManage ? (
          <Button variant="secondary" size="sm" onClick={() => setAdding(true)}>
            Add exception
          </Button>
        ) : null}
      </div>
      <div className="mt-4">
        <ModuleList keys={keys} />
      </div>
      {overrides.length > 0 ? (
        <>
          <h3 className="mt-6 text-xs font-semibold text-text-muted">Exceptions to the plan</h3>
          <ul className="mt-2 divide-y divide-border">
            {overrides.map((item) => (
              <li
                key={item.entitlementKey}
                className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm"
              >
                <div>
                  <p className="flex items-center gap-2 font-semibold text-text">
                    {moduleName(item.entitlementKey)}
                    <Badge tone={item.enabled ? 'success' : 'warning'}>
                      {item.enabled ? 'On' : 'Off'}
                    </Badge>
                  </p>
                  <p className="text-text-muted">
                    {item.reason}
                    {item.expiresAt ? `. Ends ${billingDate(item.expiresAt)}.` : ''}
                  </p>
                </div>
                {canManage ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    aria-label={`Remove the ${moduleName(item.entitlementKey)} exception`}
                    onClick={() =>
                      void run(async () => {
                        await api(`${base}/entitlement-overrides/${item.entitlementKey}`, {
                          method: 'DELETE',
                        });
                        onChanged();
                      })
                    }
                  >
                    Remove
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
          <FormError error={error} title="Could not remove the exception" />
        </>
      ) : null}
      {adding ? (
        <ExceptionDialog
          base={base}
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            onChanged();
          }}
        />
      ) : null}
    </Card>
  );
}

function ExceptionDialog({
  base,
  onClose,
  onSaved,
}: {
  base: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [key, setKey] = useState<string>(ENTITLEMENT_KEYS[0] ?? '');
  const [enabled, setEnabled] = useState(true);
  const [reason, setReason] = useState('');
  const [until, setUntil] = useState('');
  const { busy, error, run } = useAction();

  function submit(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      await api(`${base}/entitlement-overrides/${key}`, {
        method: 'PUT',
        // The whole chosen day is included.
        body: { enabled, reason, expiresAt: until ? `${until}T23:59:59Z` : null },
      });
      onSaved();
    });
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title="Add a module exception"
      description="Turns one module on or off for this organisation, whatever its plan says. The price does not change."
    >
      <form onSubmit={submit} noValidate className="flex flex-col gap-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField
            label="Module"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            error={fieldError(error, 'entitlementKey')}
          >
            {ENTITLEMENT_KEYS.map((value) => (
              <option key={value} value={value}>
                {moduleName(value)}
              </option>
            ))}
          </SelectField>
          <SelectField
            label="Set to"
            value={enabled ? 'on' : 'off'}
            onChange={(e) => setEnabled(e.target.value === 'on')}
          >
            <option value="on">On</option>
            <option value="off">Off</option>
          </SelectField>
        </div>
        <Field
          label="Reason"
          value={reason}
          maxLength={500}
          onChange={(e) => setReason(e.target.value)}
          error={fieldError(error, 'reason')}
        />
        <Field
          label="Last day (optional)"
          type="date"
          value={until}
          onChange={(e) => setUntil(e.target.value)}
          error={fieldError(error, 'expiresAt')}
        />
        <FormError error={error} title="Could not save the exception" shown={SHOWN} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={busy}>
            Save exception
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
