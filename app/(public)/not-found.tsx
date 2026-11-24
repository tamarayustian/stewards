import Link from 'next/link';

import { ErrorState } from '@/components/error-state';
import { Button } from '@/components/ui/button';

export default function NotFound() {
  return (
    <div className="flex flex-1 items-center justify-center px-5 py-12 sm:py-16">
      <ErrorState
        eyebrow="404 · Not found"
        ghost="404"
        title="This page wandered off."
        message="The link is old, or the tab was closed. Your balances are exactly where you left them."
      >
        <Button nativeButton={false} render={<Link href="/" />}>
          Back home
        </Button>
      </ErrorState>
    </div>
  );
}
