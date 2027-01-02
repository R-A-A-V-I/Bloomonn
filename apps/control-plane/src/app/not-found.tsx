import { Button, StateView } from '@bloomonn/ui';
import Link from 'next/link';

export default function NotFound() {
  return (
    <StateView
      state="empty"
      title="This page doesn't exist"
      description="Check the address, or go back to the organisations list."
      action={
        <Button asChild>
          <Link href="/">Organisations</Link>
        </Button>
      }
      titleAs="h1"
      className="min-h-dvh"
    />
  );
}
