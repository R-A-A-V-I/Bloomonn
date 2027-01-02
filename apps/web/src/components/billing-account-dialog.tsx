'use client';

import { Button, Dialog, Field, SelectField } from '@bloomonn/ui';
import {
  api,
  COUNTRIES,
  fieldError,
  FormError,
  useAction,
  type BillingAccount,
} from '@bloomonn/web-kit';
import { useState, type FormEvent } from 'react';

const TEXT_FIELDS = [
  { name: 'legalName', label: 'Registered name', autoComplete: 'organization', wide: true },
  { name: 'billingEmail', label: 'Send invoices to', autoComplete: 'email', wide: true },
  { name: 'addressLine1', label: 'Address', autoComplete: 'address-line1', wide: true },
  {
    name: 'addressLine2',
    label: 'Address, second line (optional)',
    autoComplete: 'address-line2',
    wide: true,
  },
  { name: 'city', label: 'City', autoComplete: 'address-level2', wide: false },
  { name: 'region', label: 'State or region', autoComplete: 'address-level1', wide: false },
  { name: 'postalCode', label: 'Postal code', autoComplete: 'postal-code', wide: false },
] as const;
const SHOWN = [...TEXT_FIELDS.map((field) => field.name), 'country', 'taxId'];

export function AccountDialog({
  account,
  onClose,
  onSaved,
}: {
  account: BillingAccount;
  onClose: () => void;
  onSaved: (account: BillingAccount) => void;
}) {
  const [values, setValues] = useState<Omit<BillingAccount, 'taxLabel' | 'taxRateBp'>>({
    legalName: account.legalName,
    billingEmail: account.billingEmail,
    addressLine1: account.addressLine1,
    addressLine2: account.addressLine2,
    city: account.city,
    region: account.region,
    postalCode: account.postalCode,
    country: account.country,
    taxId: account.taxId,
  });
  const { busy, error, run } = useAction();
  const set = (name: keyof typeof values, value: string) =>
    setValues((current) => ({ ...current, [name]: value }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    await run(async () => {
      const reply = await api<{ account: BillingAccount }>('/v1/billing/account', {
        method: 'PUT',
        body: values,
      });
      onSaved(reply.account);
    });
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title="Edit billing details"
      description="Used on new invoices. Invoices already issued do not change."
    >
      <form onSubmit={submit} className="flex flex-col gap-5" noValidate>
        <div className="grid gap-4 sm:grid-cols-2">
          {TEXT_FIELDS.map((field) => (
            <Field
              key={field.name}
              label={field.label}
              type={field.name === 'billingEmail' ? 'email' : 'text'}
              autoComplete={field.autoComplete}
              value={values[field.name]}
              onChange={(e) => set(field.name, e.target.value)}
              error={fieldError(error, field.name)}
              className={field.wide ? 'sm:col-span-2' : undefined}
            />
          ))}
          <SelectField
            label="Country"
            autoComplete="country"
            value={values.country}
            onChange={(e) => set('country', e.target.value)}
            error={fieldError(error, 'country')}
          >
            {COUNTRIES.map((country) => (
              <option key={country.code} value={country.code}>
                {country.name}
              </option>
            ))}
          </SelectField>
          <Field
            label="Tax number (optional)"
            hint="GSTIN, VAT number or similar"
            value={values.taxId}
            onChange={(e) => set('taxId', e.target.value)}
            error={fieldError(error, 'taxId')}
            className="sm:col-span-2"
          />
        </div>
        <FormError error={error} title="Could not save" shown={SHOWN} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={busy}>
            Save details
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
