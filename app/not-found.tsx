import Link from 'next/link';

import { ErrorShell } from '@/components/error-shell';
import { ErrorState } from '@/components/error-state';
import { Button } from '@/components/ui/button';
import { getCurrentUser } from '@/lib/auth';

export default async function NotFound() {
  const user = await getCurrentUser();

  return (
    <ErrorShell>
      <ErrorState
        eyebrow="404 · Not found"
        ghost="404"
        title="This page wandered off."
        message="The link is old, or the tab was closed. Your balances are exactly where you left them."
      >
        <Button
          variant={user ? 'outline' : 'default'}
          nativeButton={false}
          render={<Link href="/" />}
        >
          Back home
        </Button>
        {user ? (
          <Button nativeButton={false} render={<Link href="/dashboard" />}>
            Open dashboard
          </Button>
        ) : null}
      </ErrorState>
    </ErrorShell>
  );
}
