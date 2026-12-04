'use client';

import { buildWhatsAppDraft, waMeNumber, type PairItem } from '@/lib/balance-math';
import { type Currency } from '@/lib/currencies';
import { NO_PAYMENT_DETAILS, type PaymentDetails } from '@/lib/payments';
import { Button } from '@/components/ui/button';

export function WhatsAppButton({
  name,
  phone,
  items,
  viewerCurrency,
  payment = NO_PAYMENT_DETAILS,
}: {
  name: string;
  phone: string;
  items: PairItem[];
  viewerCurrency?: Currency;
  payment?: PaymentDetails;
}) {
  function openWhatsApp() {
    const draft = buildWhatsAppDraft(name, items, window.location.origin, viewerCurrency, payment);
    const url = `https://wa.me/${waMeNumber(phone)}?text=${encodeURIComponent(draft)}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  }

  return (
    <Button type="button" variant="outline" size="sm" onClick={openWhatsApp}>
      WhatsApp
    </Button>
  );
}
