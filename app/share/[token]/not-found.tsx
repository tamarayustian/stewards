import Link from 'next/link';

import { ErrorShell } from '@/components/error-shell';
import { ErrorState } from '@/components/error-state';
import { Button } from '@/components/ui/button';

export default function SharedPlanNotFound() {
  return (
    <ErrorShell>
      <ErrorState
        eyebrow="404 · Shared plan"
        ghost="404"
        title="This shared plan is no longer available."
        message="The link may have expired or sharing was stopped. Ask the person who shared it for a new link."
      >
        <Button nativeButton={false} render={<Link href="/" />}>
          Back home
        </Button>
      </ErrorState>
    </ErrorShell>
  );
}
