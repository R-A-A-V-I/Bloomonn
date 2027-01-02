import { X } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { Button } from './button.js';

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  children: ReactNode;
}

/**
 * A modal on the browser's own dialog element, which keeps focus inside, closes on Escape, hides the
 * page behind from assistive technology and returns focus when it closes.
 */
export function Dialog({ open, onClose, title, description, children }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (open && dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, [open]);

  if (!open) return null;
  return (
    <dialog
      ref={ref}
      aria-labelledby={`${id}-title`}
      aria-describedby={description ? `${id}-description` : undefined}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      className="m-auto w-full max-w-lg rounded-xl border border-border bg-surface p-6 text-sm text-text shadow-lg backdrop:bg-navy/40"
    >
      <div className="flex items-start justify-between gap-4">
        <h2 id={`${id}-title`} className="text-lg font-bold text-text">
          {title}
        </h2>
        <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close" className="-mt-1">
          <X aria-hidden className="size-4" />
        </Button>
      </div>
      {description ? (
        <div id={`${id}-description`} className="mt-1 text-sm text-text-muted">
          {description}
        </div>
      ) : null}
      <div className="mt-5">{children}</div>
    </dialog>
  );
}
