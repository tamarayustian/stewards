'use client';

import { useActionState, useEffect, useState } from 'react';

import { updatePaymentDetails } from '@/app/(app)/actions';
import { FormError } from '@/components/form-message';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { normalizeFpsId, normalizePaymeLink, paymentLines } from '@/lib/payments';

export function PaymentCard({
  fpsId,
  paymeLink,
}: {
  fpsId: string | null;
  paymeLink: string | null;
}) {
  const [state, action, pending] = useActionState(updatePaymentDetails, undefined);
  const [fps, setFps] = useState(fpsId ?? '');
  const [payme, setPayme] = useState(paymeLink ?? '');
  const { toast } = useToast();

  useEffect(() => {
    if (state && 'success' in state) {
      toast({ title: 'Payment details saved', variant: 'success' });
    }
  }, [state, toast]);

  const fpsValue = normalizeFpsId(fps);
  const paymeValue = normalizePaymeLink(payme);
  const lines = paymentLines({
    fpsId: 'value' in fpsValue ? fpsValue.value : null,
    paymeLink: 'value' in paymeValue ? paymeValue.value : null,
  });

  return (
    <form action={action} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="fpsId">FPS ID</Label>
          <Input
            id="fpsId"
            name="fpsId"
            value={fps}
            onChange={(e) => setFps(e.target.value)}
            placeholder="Phone, email, or 7-digit ID"
            autoComplete="off"
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="paymeLink">PayMe link</Label>
          <Input
            id="paymeLink"
            name="paymeLink"
            value={payme}
            onChange={(e) => setPayme(e.target.value)}
            placeholder="payme.hsbc/yourname"
            inputMode="url"
            autoComplete="off"
          />
        </div>
      </div>

      <FormError message={state && 'error' in state ? state.error : undefined} />

      <div className="border border-line bg-soft/50 px-3 py-2.5">
        <p className="eyebrow">In your reminder</p>
        {lines.length > 0 ? (
          <pre className="mt-2 whitespace-pre-wrap font-mono text-[11px] leading-relaxed text-body">
            {`You can settle whenever you're ready:\n${lines.join('\n')}`}
          </pre>
        ) : (
          <p className="mt-2 text-[11.5px] leading-relaxed text-ink-muted">
            Nothing yet. Reminders will still link to Stewards.
          </p>
        )}
      </div>

      <Button type="submit" disabled={pending}>
        {pending ? 'Saving…' : 'Save payment details'}
      </Button>
    </form>
  );
}
