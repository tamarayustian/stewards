/**
 * Participant-set validation shared by the edit action.
 *
 * `editExpense` accepts the whole participant set from the form rather than
 * trusting the expense's existing splits. These helpers keep the set rules pure:
 * at least one person, no duplicates, and every *new* person must be eligible
 * for the expense's mode. Existing participants stay allowed even when their
 * contact or group membership has gone away, so an old expense never becomes
 * uneditable.
 */

export type ParticipantSetResult = { ok: true; ids: string[] } | { ok: false; error: string };

export type PersonOption = { id: string; name: string };

/**
 * Re-add pool for the edit form: eligible people first (fresh names), then any
 * original participant not in that pool. That keeps a lapsed member/contact
 * removable and re-addable in the same edit session.
 */
export function eligibleEditParticipants(
  base: PersonOption[],
  original: PersonOption[],
  includedIds: Iterable<string>,
): PersonOption[] {
  const included = new Set(includedIds);
  const seen = new Set<string>();
  return [...base, ...original].filter((person) => {
    if (included.has(person.id) || seen.has(person.id)) return false;
    seen.add(person.id);
    return true;
  });
}

export function normalizeParticipantIds(raw: string[]): ParticipantSetResult {
  const ids = raw.filter(Boolean);
  if (ids.length === 0) {
    return { ok: false, error: 'Choose at least one person to include.' };
  }
  if (new Set(ids).size !== ids.length) {
    return { ok: false, error: 'Each person can appear only once.' };
  }
  return { ok: true, ids };
}

/** Submitted ids that are not already on the expense and may not be added. */
export function ineligibleNewParticipants(
  participantIds: string[],
  existingIds: Iterable<string>,
  allowedIds: Iterable<string>,
): string[] {
  const existing = new Set(existingIds);
  const allowed = new Set(allowedIds);
  return participantIds.filter((id) => !existing.has(id) && !allowed.has(id));
}
