'use client';

import Link from 'next/link';

import { ErrorShell } from '@/components/error-shell';
import { ErrorState } from '@/components/error-state';
import { Button } from '@/components/ui/button';

export default function Error({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <ErrorShell>
      <ErrorState
        eyebrow="Runtime error"
        ghost="500"
        title="Something broke on our end."
        message="Nothing you did, and nothing is lost. Try again and we’ll pick the ledger back up where it stopped."
        note={
          <>
            Still stuck? <a href="mailto:support@stewards.app">support@stewards.app</a>
          </>
        }
      >
        <Button variant="outline" nativeButton={false} render={<Link href="/" />}>
          Back home
        </Button>
        <Button onClick={() => reset()}>Try again</Button>
      </ErrorState>
    </ErrorShell>
  );
}
