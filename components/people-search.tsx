'use client';

import { useActionState, useState } from 'react';

import { addExistingContact, findPerson } from '@/app/(app)/actions';
import { FormError } from '@/components/form-message';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export function PeopleSearch() {
  const [query, setQuery] = useState('');
  const [searched, setSearched] = useState('');
  const { toast } = useToast();
  const [lookup, findAction, finding] = useActionState(findPerson, undefined);
  const person = lookup && 'person' in lookup ? lookup.person : null;
  const [added, addAction, adding] = useActionState(async (prev: unknown, formData: FormData) => {
    const result = await addExistingContact(prev, formData);
    if (result && 'added' in result) {
      toast({
        title: `${person?.name ?? 'Person'} added to your contacts`,
        variant: 'success',
      });
    }
    return result;
  }, undefined);
  const addedThisPerson = added && 'added' in added && person?.id === added.contactId;
  const isContact = person?.isContact || addedThisPerson;

  return (
    <div>
      <h2 className="font-heading text-[17px] font-bold tracking-[-0.03em]">
        Find someone on Stewards
      </h2>
      <p className="mt-1 text-[11px] text-ink-muted">
        Search by their phone number or exact email. Names aren&apos;t searchable.
      </p>
      <form
        action={findAction}
        onSubmit={() => setSearched(query.trim())}
        className="mt-4 space-y-2"
      >
        <Input
          name="query"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="+852 9123 4567 or friend@example.com"
          aria-label="Phone number or email"
          autoComplete="off"
        />
        <Button type="submit" className="w-full" disabled={finding || query.trim().length === 0}>
          {finding ? 'Searching…' : 'Find'}
        </Button>
      </form>
      <FormError message={lookup && 'error' in lookup ? lookup.error : undefined} />
      {person && (
        <div className="mt-3 border border-line bg-soft/40 px-3 py-2.5">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-[13px] font-semibold text-ink">{person.name}</p>
              <p className="truncate text-[10.5px] text-ink-muted">{searched}</p>
            </div>
            {isContact ? (
              <span className="shrink-0 text-[10.5px] text-ink-muted">In contacts</span>
            ) : (
              <form action={addAction}>
                <input type="hidden" name="contactId" value={person.id} />
                <Button type="submit" variant="outline" size="sm" disabled={adding}>
                  {adding ? 'Adding…' : 'Add'}
                </Button>
              </form>
            )}
          </div>
          <FormError
            className="mt-2"
            message={added && 'error' in added ? added.error : undefined}
          />
        </div>
      )}
    </div>
  );
}
