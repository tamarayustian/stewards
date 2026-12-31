'use client';

import { useActionState } from 'react';

import { settleAll } from '@/app/(app)/actions';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';

interface SettleUpCardProps {
  youOwe: string;
  unsettledCount: number;
}

export function SettleUpCard({ youOwe, unsettledCount }: SettleUpCardProps) {
  const { toast } = useToast();
  // Two overlapping taps would each record a payment: the server serialises
  // them, but the disabled button keeps the common case from firing twice at all.
  const [, action, pending] = useActionState(async () => {
    const result = await settleAll();
    if (result.skippedGroupNames.length > 0) {
      toast({
        title: `Marked as paid — skipped ${result.skippedGroupNames.join(', ')} because conversion is unavailable`,
        variant: 'info',
      });
      return;
    }
    toast({ title: 'Marked as paid', variant: 'success' });
  }, undefined);

  return (
    <section className="border-t-2 border-cobalt px-4 py-5">
      <p className="eyebrow text-cobalt">Settlement</p>
      <h2 className="mt-2 font-heading text-[19px] font-bold tracking-[-0.02em] text-ink">
        Clear the table.
      </h2>
      <p className="mt-1.5 text-[13px] leading-relaxed text-body">
        You owe <span className="font-medium text-ink">{youOwe}</span> across {unsettledCount} open{' '}
        {unsettledCount === 1 ? 'item' : 'items'}.
      </p>
      <form action={action} className="mt-4">
        <Button type="submit" variant="tang" className="w-full" disabled={pending}>
          {pending ? 'Marking…' : 'Mark all as paid'}
        </Button>
      </form>
    </section>
  );
}
