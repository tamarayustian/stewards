'use client';

import { useToast } from '@/components/toast';
import { buildWhatsAppDraft, type PairItem } from '@/lib/balance-math';
import { type Currency } from '@/lib/currencies';
import { NO_PAYMENT_DETAILS, type PaymentDetails } from '@/lib/payments';
import { Button } from '@/components/ui/button';

export function CopyMessageButton({
  name,
  items,
  viewerCurrency,
  payment = NO_PAYMENT_DETAILS,
}: {
  name: string;
  items: PairItem[];
  viewerCurrency?: Currency;
  payment?: PaymentDetails;
}) {
  const { toast } = useToast();

  async function copyMessage() {
    const draft = buildWhatsAppDraft(name, items, window.location.origin, viewerCurrency, payment);
    try {
      await navigator.clipboard.writeText(draft);
      toast({ title: 'Copied to clipboard', variant: 'success' });
    } catch {
      toast({ title: 'Could not copy', variant: 'error' });
    }
  }

  return (
    <Button type="button" variant="outline" size="sm" onClick={copyMessage}>
      Copy message
    </Button>
  );
}
