import type { ReactNode } from 'react';
import { cn } from './cn.js';
import type { Tone } from './alert.js';

const styles: Record<Tone | 'neutral', string> = {
  success: 'bg-success-bg text-success-fg',
  warning: 'bg-warning-bg text-warning-fg',
  danger: 'bg-danger-bg text-danger-fg',
  info: 'bg-info-bg text-info-fg',
  neutral: 'bg-surface-muted text-text-muted',
};

/** Short status label. The text carries the meaning; colour only reinforces it. */
export function Badge({
  tone = 'neutral',
  children,
  className,
}: {
  tone?: Tone | 'neutral';
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold',
        styles[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}
