import { cn } from './cn.js';

/** Initials avatar. Decorative: the name is always shown or announced next to it. */
export function Avatar({ name, className }: { name: string; className?: string }) {
  const initials =
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? '')
      .join('') || '?';
  return (
    <span
      aria-hidden
      className={cn(
        'inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-navy text-xs font-bold text-white',
        className,
      )}
    >
      {initials}
    </span>
  );
}
