import type { ReactNode } from 'react';
import { ConsoleShell } from '@/components/console-shell';
import { OperatorProvider } from '@/lib/operator';

export default function ConsoleLayout({ children }: { children: ReactNode }) {
  return (
    <OperatorProvider>
      <ConsoleShell>{children}</ConsoleShell>
    </OperatorProvider>
  );
}
