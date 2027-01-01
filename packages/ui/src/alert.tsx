import { CircleAlert, CircleCheck, Info, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from './cn.js';

export type Tone = 'success' | 'warning' | 'danger' | 'info';

const styles: Record<Tone, string> = {
  success: 'border-success-border bg-success-bg text-success-fg',
  warning: 'border-warning-border bg-warning-bg text-warning-fg',
  danger: 'border-danger-border bg-danger-bg text-danger-fg',
  info: 'border-info-border bg-info-bg text-info-fg',
};

const icons = { success: CircleCheck, warning: TriangleAlert, danger: CircleAlert, info: Info };

export interface AlertProps {
  tone?: Tone;
  title: string;
  children?: ReactNode;
  className?: string;
}

/** Message with an icon and a title, so tone never relies on colour alone. Errors interrupt (role=alert). */
export function Alert({ tone = 'info', title, children, className }: AlertProps) {
  const Icon = icons[tone];
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cn('flex gap-3 rounded-lg border p-3 text-sm', styles[tone], className)}
    >
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <div className="flex flex-col gap-1">
        <p className="font-semibold">{title}</p>
        {children ? <div className="text-text">{children}</div> : null}
      </div>
    </div>
  );
}
