'use client';

import { useActionState } from 'react';

import {
  archiveGroup,
  renameGroup,
  transferGroupOwnership,
  unarchiveGroup,
  updateGroupSharedCurrency,
} from '@/app/(app)/actions';
import { CurrencySelect } from '@/components/currency-select';
import { FormError } from '@/components/form-message';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { cn } from '@/lib/utils';

export function GroupArchiveForm({
  groupId,
  archived,
  className,
}: {
  groupId: string;
  archived: boolean;
  className?: string;
}) {
  const { toast } = useToast();
  const [state, action, pending] = useActionState(async (prev: unknown, formData: FormData) => {
    const result = await (archived ? unarchiveGroup : archiveGroup)(prev, formData);
    if (result && !('error' in result)) {
      toast({ title: archived ? 'Group unarchived' : 'Group archived', variant: 'success' });
    }
    return result;
  }, undefined);

  return (
    <form action={action} className={cn('space-y-2', className)}>
      <input type="hidden" name="groupId" value={groupId} />
      <Button
        type="submit"
        size="sm"
        variant={archived ? 'outline' : 'destructive'}
        disabled={pending}
      >
        {pending
          ? archived
            ? 'Unarchiving…'
            : 'Archiving…'
          : archived
            ? 'Unarchive group'
            : 'Archive group'}
      </Button>
      <FormError message={state && 'error' in state ? state.error : undefined} />
    </form>
  );
}

function RenameForm({
  groupId,
  name,
  disabled,
}: {
  groupId: string;
  name: string;
  disabled: boolean;
}) {
  const [state, action, pending] = useActionState(renameGroup, undefined);
  const saved = state !== undefined && !state.error;

  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="groupId" value={groupId} />
      <div className="space-y-2">
        <Label htmlFor="group-settings-name">Group name</Label>
        <Input
          id="group-settings-name"
          key={name}
          name="name"
          defaultValue={name}
          disabled={disabled || pending}
          required
        />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" disabled={disabled || pending}>
          {pending ? 'Saving…' : 'Save name'}
        </Button>
        {saved ? <span className="text-[11px] text-sage">Name saved.</span> : null}
      </div>
      {disabled ? (
        <p className="text-[11px] text-ink-muted">Unarchive this group to rename it.</p>
      ) : null}
      <FormError message={state?.error} />
    </form>
  );
}

function SharedCurrencyForm({
  groupId,
  currency,
  disabledReason,
}: {
  groupId: string;
  currency: string;
  disabledReason: string | null;
}) {
  const disabled = disabledReason !== null;
  const { toast } = useToast();
  const [state, action, pending] = useActionState(async (prev: unknown, formData: FormData) => {
    const result = await updateGroupSharedCurrency(prev, formData);
    if (result && !('error' in result)) {
      toast({ title: 'Shared currency updated', variant: 'success' });
    }
    return result;
  }, undefined);
  const saved = state !== undefined && !state.error;

  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="groupId" value={groupId} />
      <div className="space-y-2">
        <Label htmlFor="group-settings-currency">Shared currency</Label>
        <CurrencySelect
          id="group-settings-currency"
          name="currency"
          defaultValue={currency}
          disabled={disabled || pending}
          required
        />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" disabled={disabled || pending}>
          {pending ? 'Saving…' : 'Save currency'}
        </Button>
        {saved ? <span className="text-[11px] text-sage">Currency saved.</span> : null}
      </div>
      {disabledReason ? <p className="text-[11px] text-ink-muted">{disabledReason}</p> : null}
      <FormError message={state?.error} />
    </form>
  );
}

function TransferOwnershipForm({
  groupId,
  targets,
  disabled,
}: {
  groupId: string;
  targets: { id: string; name: string }[];
  disabled: boolean;
}) {
  const [state, action, pending] = useActionState(transferGroupOwnership, undefined);
  const transferred = state !== undefined && !state.error;

  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="groupId" value={groupId} />
      <div className="space-y-2">
        <Label htmlFor="group-settings-owner">New owner</Label>
        <Select
          id="group-settings-owner"
          name="targetUserId"
          defaultValue=""
          required
          disabled={disabled || pending}
        >
          <option value="" disabled>
            Choose a member
          </option>
          {targets.map((target) => (
            <option key={target.id} value={target.id}>
              {target.name}
            </option>
          ))}
        </Select>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" variant="outline" disabled={disabled || pending}>
          {pending ? 'Transferring…' : 'Transfer ownership'}
        </Button>
        {transferred ? <span className="text-[11px] text-sage">Ownership transferred.</span> : null}
      </div>
      {disabled ? (
        <p className="text-[11px] text-ink-muted">Unarchive this group to transfer ownership.</p>
      ) : null}
      <FormError message={state?.error} />
    </form>
  );
}

export function GroupSettings({
  groupId,
  name,
  archived,
  sharedCurrency,
  hasActiveGroupPayments,
  transferTargets,
}: {
  groupId: string;
  name: string;
  archived: boolean;
  sharedCurrency: string;
  hasActiveGroupPayments: boolean;
  transferTargets: { id: string; name: string }[];
}) {
  const sharedCurrencyDisabledReason = archived
    ? 'Unarchive this group to change its shared currency.'
    : hasActiveGroupPayments
      ? 'Settle up before changing the shared currency.'
      : null;
  return (
    <Dialog>
      <DialogTrigger
        render={
          <Button type="button" variant="outline" size="sm">
            Group settings
          </Button>
        }
      />
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Group settings</DialogTitle>
          <DialogDescription>
            Rename the tab, set its shared currency, hand ownership to another member, or archive it
            when the group stops splitting.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-6">
          <RenameForm groupId={groupId} name={name} disabled={archived} />
          <div className="border-t border-line pt-5">
            <h3 className="eyebrow text-cobalt">Shared currency</h3>
            <p className="mt-2 mb-3 text-[12px] leading-relaxed text-body">
              Used for group totals, settlement plan and shared snapshots. Native expense amounts
              stay as recorded.
            </p>
            <SharedCurrencyForm
              groupId={groupId}
              currency={sharedCurrency}
              disabledReason={sharedCurrencyDisabledReason}
            />
          </div>
          <div className="border-t border-line pt-5">
            <h3 className="eyebrow text-cobalt">Ownership</h3>
            <p className="mt-2 mb-3 text-[12px] leading-relaxed text-body">
              Make another member the owner. You stay on the tab as a member and lose access to
              group settings.
            </p>
            {transferTargets.length > 0 ? (
              <TransferOwnershipForm
                groupId={groupId}
                targets={transferTargets}
                disabled={archived}
              />
            ) : (
              <p className="text-[12px] leading-relaxed text-ink-muted">
                No other member has an account yet. Someone needs to join before you can transfer
                ownership.
              </p>
            )}
          </div>
          <div className="border-t border-line pt-5">
            <h3 className="eyebrow text-cobalt">Archive</h3>
            <p className="mt-2 mb-3 text-[12px] leading-relaxed text-body">
              {archived
                ? 'This group is archived. Unarchive it to add, edit or delete expenses, or to invite people.'
                : 'Archive pauses new expenses and invites. Existing debts stay visible and can still be settled.'}
            </p>
            <GroupArchiveForm groupId={groupId} archived={archived} />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
