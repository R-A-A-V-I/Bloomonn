import { CircleAlert, Inbox, Lock } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from './cn.js';
import { Spinner } from './spinner.js';

export type ViewState = 'loading' | 'empty' | 'error' | 'denied';

const icons = { empty: Inbox, error: CircleAlert, denied: Lock };

export interface StateViewProps {
  state: ViewState;
  title: string;
  description?: ReactNode;
  /** A retry button, a link to ask for access, and so on. */
  action?: ReactNode;
  /** Heading level of the title: h1 when the state fills the page, h2 inside a section. */
  titleAs?: 'h1' | 'h2' | 'h3';
  className?: string;
}

/**
 * The loading, empty, error and permission-denied states every screen needs (DesignSystem.md).
 * Success is the screen itself.
 */
export function StateView({
  state,
  title,
  description,
  action,
  titleAs: Title = 'h2',
  className,
}: StateViewProps) {
  const body =
    state === 'loading' ? (
      <Spinner size="lg" label={title} className="text-primary" />
    ) : (
      (() => {
        const Icon = icons[state];
        return (
          <span
            className={cn(
              'flex size-12 items-center justify-center rounded-full',
              state === 'error'
                ? 'bg-danger-bg text-danger-fg'
                : 'bg-surface-muted text-text-muted',
            )}
          >
            <Icon aria-hidden className="size-6" />
          </span>
        );
      })()
    );
  return (
    <div
      role={state === 'error' ? 'alert' : undefined}
      className={cn('flex flex-col items-center gap-3 px-6 py-12 text-center', className)}
    >
      {body}
      {state === 'loading' ? null : (
        <Title className="text-md font-semibold text-text">{title}</Title>
      )}
      {description ? <div className="max-w-md text-sm text-text-muted">{description}</div> : null}
      {action}
    </div>
  );
}
