'use client';

import { useRouter } from 'next/navigation';
import { useActionState } from 'react';

import { createGroup } from '@/app/(app)/actions';
import { CurrencySelect } from '@/components/currency-select';
import { FormError } from '@/components/form-message';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export function GroupForm({ defaultCurrency }: { defaultCurrency?: string }) {
  const router = useRouter();
  const { toast } = useToast();
  const [state, action, pending] = useActionState(async (prev: unknown, formData: FormData) => {
    const result = await createGroup(prev, formData);
    if (result && 'ok' in result) {
      toast({ title: 'Group created', variant: 'success' });
      router.push(`/people/${result.groupId}`);
    }
    return result;
  }, undefined);

  return (
    <Dialog>
      <DialogTrigger
        render={
          <Button type="button">
            <span aria-hidden>+</span>
            New group
          </Button>
        }
      />
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New group</DialogTitle>
          <DialogDescription>
            A shared tab for the people you split with most often.
          </DialogDescription>
        </DialogHeader>
        <form action={action} className="mt-4 space-y-4">
          <div className="space-y-2">
            <Label htmlFor="group-name">Group name</Label>
            <Input id="group-name" name="name" placeholder="e.g. Roommates" required />
          </div>
          <div className="space-y-2">
            <Label htmlFor="group-description">Description (optional)</Label>
            <Input id="group-description" name="description" placeholder="e.g. Flat 4B bills" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="group-currency">Shared currency</Label>
            <CurrencySelect
              id="group-currency"
              name="sharedCurrency"
              defaultValue={defaultCurrency ?? 'HKD'}
              disabled={pending}
            />
            <p className="text-[11px] leading-relaxed text-ink-muted">
              Used for group totals, settlement plan and shared snapshots.
            </p>
          </div>
          <FormError message={state && 'error' in state ? state.error : undefined} />
          <div className="flex justify-end gap-2 pt-1">
            <DialogClose
              render={
                <Button type="button" variant="outline" disabled={pending}>
                  Cancel
                </Button>
              }
            />
            <Button type="submit" disabled={pending}>
              {pending ? 'Creating…' : 'Create group'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
