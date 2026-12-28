'use client';

import { useActionState, useState } from 'react';

import { updateContactPhone } from '@/app/(app)/actions';
import { FormError } from '@/components/form-message';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export function AddPhoneForm({ userId }: { userId: string }) {
  const [phone, setPhone] = useState('');
  const { toast } = useToast();
  const [state, action, pending] = useActionState(async (prev: unknown, formData: FormData) => {
    const result = await updateContactPhone(prev, formData);
    if (result && !('error' in result)) {
      toast({ title: 'Phone number saved', variant: 'success' });
    }
    return result;
  }, undefined);

  return (
    <form action={action} className="flex items-center gap-2">
      <input type="hidden" name="userId" value={userId} />
      <Input
        name="phone"
        value={phone}
        onChange={(e) => setPhone(e.target.value)}
        type="tel"
        placeholder="+852…"
        aria-label="Phone number"
        className="h-10 w-40"
      />
      <Button
        type="submit"
        variant="outline"
        size="sm"
        disabled={pending || phone.trim().length === 0}
      >
        {pending ? 'Saving…' : 'Add phone'}
      </Button>
      <FormError message={state && 'error' in state ? state.error : undefined} />
    </form>
  );
}
