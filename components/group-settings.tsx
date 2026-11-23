'use client';

import { useActionState } from 'react';

import { archiveGroup, renameGroup, unarchiveGroup } from '@/app/(app)/actions';
import { FormError } from '@/components/form-message';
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
  const [state, action, pending] = useActionState(
    archived ? unarchiveGroup : archiveGroup,
    undefined,
  );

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
      <FormError message={state?.error} />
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

export function GroupSettings({
  groupId,
  name,
  archived,
}: {
  groupId: string;
  name: string;
  archived: boolean;
}) {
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
            Rename the tab, or archive it when the group stops splitting.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-6">
          <RenameForm groupId={groupId} name={name} disabled={archived} />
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
