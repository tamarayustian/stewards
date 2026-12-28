'use client';

import { useActionState } from 'react';

import { addContactToGroup } from '@/app/(app)/actions';
import { FormError } from '@/components/form-message';
import { StatePill } from '@/components/state-pill';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';

export type GroupContactCandidate = {
  id: string;
  name: string;
  isRegistered: boolean;
};

function ContactRow({ groupId, contact }: { groupId: string; contact: GroupContactCandidate }) {
  const { toast } = useToast();
  const [state, action, pending] = useActionState(async (prev: unknown, formData: FormData) => {
    const result = await addContactToGroup(prev, formData);
    if (result && 'ok' in result) {
      toast({ title: `${contact.name} added to the group`, variant: 'success' });
    }
    return result;
  }, undefined);

  return (
    <li className="py-2.5">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[13px] font-medium text-ink">{contact.name}</span>
          <StatePill tone={contact.isRegistered ? 'settled' : 'pending'}>
            {contact.isRegistered ? 'On Stewards' : 'Contact'}
          </StatePill>
        </div>
        <form action={action}>
          <input type="hidden" name="groupId" value={groupId} />
          <input type="hidden" name="contactId" value={contact.id} />
          <Button type="submit" variant="outline" size="sm" disabled={pending}>
            {pending ? 'Adding…' : 'Add'}
          </Button>
        </form>
      </div>
      <FormError message={state && 'error' in state ? state.error : undefined} />
    </li>
  );
}

export function GroupContactPicker({
  groupId,
  contacts,
}: {
  groupId: string;
  contacts: GroupContactCandidate[];
}) {
  return (
    <div>
      <p className="eyebrow text-ink-muted">From your contacts</p>
      <ul className="mt-2 divide-y divide-line border-y border-line">
        {contacts.map((contact) => (
          <ContactRow key={contact.id} groupId={groupId} contact={contact} />
        ))}
      </ul>
      <p className="mt-1.5 text-[10.5px] text-ink-muted">
        Not in your contacts? Invite them by email below.
      </p>
    </div>
  );
}
