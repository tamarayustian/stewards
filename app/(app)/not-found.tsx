import Link from 'next/link';

import { ErrorState } from '@/components/error-state';
import { Button } from '@/components/ui/button';

export default function NotFound() {
  return (
    <div className="flex min-h-[60vh] items-center justify-center">
      <ErrorState
        eyebrow="404 · Not found"
        ghost="404"
        title="This page wandered off."
        message="The link is old, or the tab was closed. Your balances are exactly where you left them."
      >
        <Button variant="outline" nativeButton={false} render={<Link href="/" />}>
          Back home
        </Button>
        <Button nativeButton={false} render={<Link href="/dashboard" />}>
          Open dashboard
        </Button>
      </ErrorState>
    </div>
  );
}
