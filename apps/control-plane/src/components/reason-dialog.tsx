'use client';

import { Button, Dialog, Field } from '@bloomonn/ui';
import { fieldError, FormError, useAction } from '@bloomonn/web-kit';
import { useState, type ReactNode } from 'react';

/** Asks why before a change the customer will notice. The reason goes in their audit log. */
export function ReasonDialog({
  title,
  description,
  confirm,
  danger = false,
  onConfirm,
  onClose,
}: {
  title: string;
  description: ReactNode;
  confirm: string;
  danger?: boolean;
  onConfirm: (reason: string) => Promise<void>;
  onClose: () => void;
}) {
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction();
  return (
    <Dialog open onClose={onClose} title={title} description={description}>
      <form
        noValidate
        className="flex flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          void run(() => onConfirm(reason));
        }}
      >
        <Field
          label="Reason"
          hint="Kept in the organisation's audit log, where its owners can read it."
          value={reason}
          maxLength={500}
          onChange={(e) => setReason(e.target.value)}
          error={fieldError(error, 'reason')}
        />
        <FormError error={error} title="That did not work" shown={['reason']} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant={danger ? 'danger' : 'primary'} loading={busy}>
            {confirm}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
