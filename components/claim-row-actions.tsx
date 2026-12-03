'use client';

import { useActionState } from 'react';

import { claimGhost, declineGhost } from '@/app/(app)/actions';
import { FormError } from '@/components/form-message';
import { Button } from '@/components/ui/button';

/**
 * One claim's two decisions. Each row owns its action state so a blocked merge
 * names that claim's expense without wiping the rest of the list.
 */
export function ClaimRowActions({ claimId }: { claimId: string }) {
  const [claimState, claimAction, claimPending] = useActionState(claimGhost, undefined);
  const [declineState, declineAction, declinePending] = useActionState(declineGhost, undefined);

  return (
    <div className="col-span-2 w-full sm:col-span-1 sm:w-auto">
      <div className="flex w-full gap-2">
        <form action={claimAction} className="flex-1 sm:flex-none">
          <input type="hidden" name="claimId" value={claimId} />
          <Button
            type="submit"
            disabled={claimPending}
            className="h-11 w-full sm:h-[38px] sm:w-auto"
          >
            {claimPending ? 'Claiming…' : 'That’s me'}
          </Button>
        </form>
        <form action={declineAction} className="flex-1 sm:flex-none">
          <input type="hidden" name="claimId" value={claimId} />
          <Button
            type="submit"
            variant="outline"
            disabled={declinePending}
            className="h-11 w-full sm:h-[38px] sm:w-auto"
          >
            {declinePending ? 'Declining…' : 'Not me'}
          </Button>
        </form>
      </div>
      <FormError message={claimState?.error ?? declineState?.error} className="mt-2 text-[11px]" />
    </div>
  );
}
