'use client';

import { useActionState, useState } from 'react';

import {
  AlertDialogPopup,
  AlertDialogRoot,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { FormError } from '@/components/form-message';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';

export function ConfirmAction({
  action,
  fields,
  title,
  description,
  confirmLabel,
  pendingLabel = 'Processing…',
  cancelLabel = 'Cancel',
  successMessage,
  trigger,
}: {
  action: (prevState: unknown, formData: FormData) => Promise<{ error?: string } | void>;
  fields: { name: string; value: string }[];
  title: string;
  description: string;
  confirmLabel: string;
  pendingLabel?: string;
  cancelLabel?: string;
  successMessage?: string;
  trigger: React.ReactElement;
}) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [state, actionFn, pending] = useActionState(
    async (prevState: unknown, formData: FormData) => {
      const result = await action(prevState, formData);
      if (result && 'error' in result && result.error) return result;
      if (successMessage) toast({ title: successMessage, variant: 'success' });
      setOpen(false);
      return result;
    },
    undefined,
  );

  return (
    <>
      <AlertDialogRoot open={open} onOpenChange={setOpen}>
        <AlertDialogTrigger render={trigger} />
        <AlertDialogPopup>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <p className="mt-2 text-[13px] text-body">{description}</p>
          <div className="mt-6 flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setOpen(false)}>
              {cancelLabel}
            </Button>
            <form action={actionFn}>
              {fields.map((f) => (
                <input key={f.name} type="hidden" name={f.name} value={f.value} />
              ))}
              <Button type="submit" variant="destructive" size="sm" disabled={pending}>
                {pending ? pendingLabel : confirmLabel}
              </Button>
            </form>
          </div>
        </AlertDialogPopup>
      </AlertDialogRoot>
      <FormError message={state?.error} />
    </>
  );
}
