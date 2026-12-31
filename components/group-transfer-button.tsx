'use client';

import { useActionState } from 'react';

import { settleGroupTransfer } from '@/app/(app)/actions';
import { FormError } from '@/components/form-message';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';

/**
 * Records a simplified group transfer. The group page and a person's page both
 * use this same group-level payment path, never a pair allocation.
 */
export function MarkGroupTransferButton({
  groupId,
  debtorId,
  creditorId,
  currency,
  label,
  pendingLabel = 'Recording…',
  title,
}: {
  groupId: string;
  debtorId: string;
  creditorId: string;
  currency: string;
  label: 'Mark paid' | 'Mark received' | 'Record payment';
  pendingLabel?: string;
  title: string;
}) {
  const { toast } = useToast();
  const [state, action, pending] = useActionState(async (prev: unknown, formData: FormData) => {
    const result = await settleGroupTransfer(prev, formData);
    if (result && !('error' in result)) {
      toast({
        title:
          label === 'Mark received'
            ? 'Marked as received'
            : label === 'Record payment'
              ? 'Payment recorded'
              : 'Marked as paid',
        variant: 'success',
      });
    }
    return result;
  }, undefined);

  return (
    <form action={action} className="flex shrink-0 items-center gap-2">
      <input type="hidden" name="groupId" value={groupId} />
      <input type="hidden" name="debtorId" value={debtorId} />
      <input type="hidden" name="creditorId" value={creditorId} />
      <input type="hidden" name="currency" value={currency} />
      <Button
        type="submit"
        variant="ghost"
        size="sm"
        className="relative h-6 rounded-[4px] border border-line-strong bg-paper px-2 font-mono text-[9px] font-medium uppercase tracking-[0.12em] text-sage hover:bg-tint hover:text-cobalt-deep after:absolute after:-inset-1.5 after:content-['']"
        disabled={pending}
        title={title}
      >
        {pending ? pendingLabel : label}
      </Button>
      <FormError message={state && 'error' in state ? state.error : undefined} />
    </form>
  );
}
