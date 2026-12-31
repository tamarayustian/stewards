'use client';

import { useRouter } from 'next/navigation';
import {
  useActionState,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
} from 'react';
import { X } from 'lucide-react';

import { createExpense, editExpense } from '@/app/(app)/actions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Money } from '@/components/money';
import { PersonAvatar } from '@/components/person-avatar';
import { FormError } from '@/components/form-message';
import { useToast } from '@/components/toast';
import { useAddFriend } from '@/components/use-add-friend';
import { useInviteLink } from '@/components/use-invite-link';
import { CURRENCIES, type Currency, validateCurrency } from '@/lib/currencies';
import { expenseDateMax, localExpenseDateKey } from '@/lib/expense-date';
import { eligibleEditParticipants } from '@/lib/expense-participants';
import { formatMoney } from '@/lib/money';
import { expenseRateTargetCurrency, fetchExchangeRate } from '@/lib/rates';
import { equalParticipantAmounts, formatAmount, totalCents } from '@/lib/splits';

type Mode = 'group' | 'direct';

interface MemberOption {
  id: string;
  name: string;
}

interface GroupOption {
  id: string;
  name: string;
  sharedCurrency: string;
  memberCount: number;
  members: MemberOption[];
}

interface UserOption {
  id: string;
  name: string;
}

export type InitialExpense = {
  id: string;
  groupId: string | null;
  amount: string;
  note: string | null;
  occurredAt?: string;
  paidById: string;
  participants: Participant[];
  splits: Record<string, string>;
  currency?: Currency;
};

interface Participant {
  id: string;
  name: string;
}

export function AddExpenseForm({
  groups,
  users,
  groupMembersForEdit,
  currentUserId,
  initialExpense,
  initialGroupId,
  homeCurrency = 'HKD',
  returnTo = '/dashboard',
}: {
  groups: GroupOption[];
  users: UserOption[];
  /** The edited expense's current group members, independent of viewer membership. */
  groupMembersForEdit?: MemberOption[];
  currentUserId: string;
  initialExpense?: InitialExpense;
  initialGroupId?: string;
  homeCurrency?: Currency;
  returnTo?: string;
}) {
  const initialMode: Mode = initialExpense
    ? initialExpense.groupId
      ? 'group'
      : 'direct'
    : groups.length > 0
      ? 'group'
      : 'direct';
  const initialSelectedGroupId = initialExpense?.groupId ?? initialGroupId ?? groups[0]?.id ?? '';
  const initialCurrency = initialExpense?.currency ?? 'HKD';
  const [mode, setMode] = useState<Mode>(initialMode);
  const [selectedGroupId, setSelectedGroupId] = useState<string>(initialSelectedGroupId);
  const [selectedUsers, setSelectedUsers] = useState<string[]>(
    initialExpense
      ? initialExpense.participants.filter((p) => p.id !== currentUserId).map((p) => p.id)
      : [],
  );
  const [selectedGroupUserIds, setSelectedGroupUserIds] = useState<string[]>(() => {
    const initialGroup = groups.find(
      (g) => g.id === (initialExpense?.groupId ?? initialGroupId ?? groups[0]?.id ?? ''),
    );
    return (initialGroup?.members ?? []).map((m) => m.id);
  });
  // Editing owns its participant set: add/remove is allowed, and the payer is
  // kept inside it. Create mode derives the set from the mode instead.
  const [editParticipantState, setEditParticipantState] = useState<Participant[]>(
    initialExpense?.participants ?? [],
  );
  const [addPick, setAddPick] = useState('');
  const [friends, setFriends] = useState<UserOption[]>(users);
  const [showAddFriend, setShowAddFriend] = useState(false);
  const [totalAmount, setTotalAmount] = useState(initialExpense?.amount ?? '');
  // Every split is a natural bill share, including the payer's. Editing starts
  // from exactly what is stored so a payer self-share is never flattened.
  const [amounts, setAmounts] = useState<Record<string, string>>(() => ({
    ...(initialExpense?.splits ?? {}),
  }));
  const [note, setNote] = useState(initialExpense?.note ?? '');
  const [occurredAt, setOccurredAt] = useState(initialExpense?.occurredAt ?? '');
  const today = useSyncExternalStore(
    () => () => {},
    () => localExpenseDateKey(),
    () => '',
  );
  const dateMax = expenseDateMax(today, initialExpense?.occurredAt);
  const [customized, setCustomized] = useState(Boolean(initialExpense));
  const [payerId, setPayerId] = useState<string>(initialExpense?.paidById ?? currentUserId);
  const [currency, setCurrency] = useState<Currency>(initialCurrency);
  const [rateInfo, setRateInfo] = useState<{ rate: number; from: Currency; to: Currency } | null>(
    null,
  );
  const [rateError, setRateError] = useState<string | null>(null);
  const [rateLoading, setRateLoading] = useState(
    initialCurrency !==
      expenseRateTargetCurrency(
        initialMode,
        groups.find((g) => g.id === initialSelectedGroupId)?.sharedCurrency,
        homeCurrency,
      ),
  );
  const router = useRouter();
  const { toast } = useToast();
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const [navigating, startNavigation] = useTransition();
  const [state, action, pending] = useActionState(async (prev: unknown, formData: FormData) => {
    const result = initialExpense
      ? await editExpense(prev, formData)
      : await createExpense(prev, formData);
    if (result && 'ok' in result && alive.current) {
      toast({ title: initialExpense ? 'Expense saved' : 'Expense added', variant: 'success' });
      startNavigation(() => router.push(returnTo));
    }
    return result;
  }, undefined);
  const busy = pending || navigating;
  const friend = useAddFriend((added) => {
    setFriends((prev) => (prev.some((f) => f.id === added.id) ? prev : [...prev, added]));
    setSelectedUsers((prev) => (prev.includes(added.id) ? prev : [...prev, added.id]));
    // A newly added friend joins at 0.00 (the same rule as editing), leaving
    // everyone else's custom shares untouched.
    setAmounts((prev) => (prev[added.id] === undefined ? { ...prev, [added.id]: '0.00' } : prev));
    setShowAddFriend(false);
  });
  const { copied, copyInviteLink } = useInviteLink();

  function copyInviteToClipboard() {
    void copyInviteLink({ name: friend.name, email: friend.email }).then((ok) => {
      if (!ok) friend.setError('Could not copy the link.');
    });
  }

  const selectedGroup = groups.find((g) => g.id === selectedGroupId);
  const rateTarget = expenseRateTargetCurrency(mode, selectedGroup?.sharedCurrency, homeCurrency);

  useEffect(() => {
    if (currency === rateTarget) return;

    let cancelled = false;

    fetchExchangeRate(currency, rateTarget).then((result) => {
      if (cancelled) return;
      setRateLoading(false);
      if ('error' in result) {
        setRateError(result.error);
        setRateInfo(null);
      } else {
        setRateInfo({ rate: result.rate, from: currency, to: rateTarget });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [currency, rateTarget]);

  const directParticipants: Participant[] = [
    { id: currentUserId, name: 'You' },
    ...selectedUsers.map((id) => ({
      id,
      name: friends.find((f) => f.id === id)?.name ?? 'Friend',
    })),
  ];

  const groupMembers: Participant[] = (selectedGroup?.members ?? []).map((m) => ({
    id: m.id,
    name: m.id === currentUserId ? 'You' : m.name,
  }));
  const groupParticipants: Participant[] = groupMembers.filter((m) =>
    selectedGroupUserIds.includes(m.id),
  );

  const participants: Participant[] = initialExpense
    ? editParticipantState
    : mode === 'group'
      ? groupParticipants
      : directParticipants;

  // The payer select only ever offers the current participant set, so a
  // removed payer cannot be submitted.
  const payerOptions: Participant[] = [
    ...participants.filter((p) => p.id === currentUserId),
    ...participants.filter((p) => p.id !== currentUserId),
  ];

  // People who can be added, never people already on the expense. Group edits
  // use the expense group's members even if the viewer has lapsed out of it;
  // every original participant stays removable/re-addable in this session.
  const eligibleEditPeople: Participant[] = (() => {
    if (!initialExpense) return [];
    const base: Participant[] =
      mode === 'group'
        ? (groupMembersForEdit ?? selectedGroup?.members ?? []).map((m) => ({
            id: m.id,
            name: m.id === currentUserId ? 'You' : m.name,
          }))
        : [{ id: currentUserId, name: 'You' }, ...friends.map((f) => ({ id: f.id, name: f.name }))];
    return eligibleEditParticipants(
      base,
      initialExpense.participants,
      editParticipantState.map((person) => person.id),
    );
  })();

  const removedParticipants = initialExpense
    ? initialExpense.participants.filter(
        (person) => !editParticipantState.some((current) => current.id === person.id),
      )
    : [];

  // The payer must be one of the people in the split. When a participant set
  // change removes the payer, fall back to the viewer (or the first remaining
  // person) so the select never points at someone who isn't listed. Returns
  // the effective payer so an equal split places extra cents starting there.
  function resolvePayer(nextParticipants: Participant[]): string {
    if (nextParticipants.some((p) => p.id === payerId)) return payerId;
    const nextPayer =
      nextParticipants.find((p) => p.id === currentUserId)?.id ?? nextParticipants[0]?.id ?? '';
    setPayerId(nextPayer);
    return nextPayer;
  }

  function resetRateForTarget(target: Currency) {
    setRateInfo(null);
    setRateError(null);
    setRateLoading(currency !== target);
  }

  function chooseMode(next: Mode) {
    setMode(next);
    if (next === 'group') {
      const first = groups[0];
      resetRateForTarget(expenseRateTargetCurrency('group', first?.sharedCurrency, homeCurrency));
      setSelectedGroupId(first?.id ?? '');
      const memberIds = (first?.members ?? []).map((m) => m.id);
      setSelectedGroupUserIds(memberIds);
      const rows = (first?.members ?? []).map((m) => ({
        id: m.id,
        name: m.id === currentUserId ? 'You' : m.name,
      }));
      const nextPayer = resolvePayer(rows);
      if (first && !customized) {
        setAmounts(equalParticipantAmounts(rows, totalAmount, nextPayer));
      }
    } else {
      resetRateForTarget(homeCurrency);
      const nextPayer = resolvePayer(directParticipants);
      if (!customized) {
        setAmounts(equalParticipantAmounts(directParticipants, totalAmount, nextPayer));
      }
    }
  }

  function toggleUser(id: string) {
    const next = selectedUsers.includes(id)
      ? selectedUsers.filter((u) => u !== id)
      : [...selectedUsers, id];

    setSelectedUsers(next);

    const rows: Participant[] = [
      { id: currentUserId, name: 'You' },
      ...next.map((u) => ({ id: u, name: friends.find((f) => f.id === u)?.name ?? 'Friend' })),
    ];

    const nextPayer = resolvePayer(rows);

    if (customized) {
      setAmounts((prev) => {
        const nextAmounts = { ...prev };
        rows.forEach((r) => {
          if (nextAmounts[r.id] === undefined) nextAmounts[r.id] = '0.00';
        });
        return nextAmounts;
      });
    } else {
      setAmounts(equalParticipantAmounts(rows, totalAmount, nextPayer));
    }
  }

  function toggleGroupUser(id: string) {
    const next = selectedGroupUserIds.includes(id)
      ? selectedGroupUserIds.filter((u) => u !== id)
      : [...selectedGroupUserIds, id];
    setSelectedGroupUserIds(next);
    const rows = groupMembers.filter((m) => next.includes(m.id));
    const nextPayer = resolvePayer(rows);
    if (customized) {
      setAmounts((prev) => {
        const nextAmounts = { ...prev };
        rows.forEach((r) => {
          if (nextAmounts[r.id] === undefined) nextAmounts[r.id] = '0.00';
        });
        return nextAmounts;
      });
    } else {
      setAmounts(equalParticipantAmounts(rows, totalAmount, nextPayer));
    }
  }

  function removeParticipant(id: string) {
    const next = editParticipantState.filter((person) => person.id !== id);
    setEditParticipantState(next);
    const nextPayer = resolvePayer(next);
    setAmounts((prev) => {
      if (customized) {
        // A custom share belongs to the person; removing them never
        // redistributes it onto everyone else.
        const nextAmounts = { ...prev };
        delete nextAmounts[id];
        return nextAmounts;
      }
      return equalParticipantAmounts(next, totalAmount, nextPayer);
    });
  }

  function addParticipant(id: string) {
    const person = eligibleEditPeople.find((candidate) => candidate.id === id);
    if (!person) return;
    setEditParticipantState((prev) =>
      prev.some((current) => current.id === person.id) ? prev : [...prev, person],
    );
    // A newly added participant starts at 0.00; the user assigns their share
    // (or uses Split equally) instead of silently changing everyone else's.
    setAmounts((prev) => ({ ...prev, [person.id]: '0.00' }));
    setAddPick('');
  }

  function selectGroup(id: string) {
    setSelectedGroupId(id);
    const group = groups.find((g) => g.id === id);
    resetRateForTarget(expenseRateTargetCurrency('group', group?.sharedCurrency, homeCurrency));
    setSelectedGroupUserIds((group?.members ?? []).map((m) => m.id));
    const rows: Participant[] = (group?.members ?? []).map((m) => ({
      id: m.id,
      name: m.id === currentUserId ? 'You' : m.name,
    }));
    const nextPayer = resolvePayer(rows);
    if (!customized) setAmounts(equalParticipantAmounts(rows, totalAmount, nextPayer));
  }

  function handleTotalChange(value: string) {
    setTotalAmount(value);
    if (!customized) setAmounts(equalParticipantAmounts(participantsRefresh(), value, payerId));
  }

  function participantsRefresh(): Participant[] {
    if (initialExpense) return editParticipantState;
    return mode === 'group'
      ? groupParticipants
      : [
          { id: currentUserId, name: 'You' },
          ...selectedUsers.map((id) => ({
            id,
            name: friends.find((f) => f.id === id)?.name ?? 'Friend',
          })),
        ];
  }

  function splitEquallyNow() {
    setAmounts(equalParticipantAmounts(participantsRefresh(), totalAmount, payerId));
    setCustomized(false);
  }

  function handleAmountChange(id: string, value: string) {
    setAmounts((prev) => ({ ...prev, [id]: value }));
    setCustomized(true);
  }

  function presetICoveredIt() {
    const totalStr = formatAmount(totalCentsValue);
    const next: Record<string, string> = {};
    participantsRefresh().forEach((p) => {
      next[p.id] = p.id === currentUserId ? '0.00' : totalStr;
    });
    setAmounts(next);
    setCustomized(true);
  }

  function presetOtherCoveredIt() {
    const rows = participantsRefresh();
    if (rows.length !== 2 || payerId === currentUserId) return;
    const totalStr = formatAmount(totalCentsValue);
    const next: Record<string, string> = {};
    rows.forEach((p) => {
      next[p.id] = p.id === currentUserId ? totalStr : '0.00';
    });
    setAmounts(next);
    setCustomized(true);
  }

  function preventSubmit(event: React.KeyboardEvent) {
    if (event.key === 'Enter') event.preventDefault();
  }

  const addFriendPanel = (
    <div className="mt-2 space-y-2 border border-line bg-soft p-3">
      <p className="eyebrow">Add a friend by name</p>
      <Input
        value={friend.name}
        onChange={(e) => friend.setName(e.target.value)}
        onKeyDown={preventSubmit}
        placeholder="Friend's name"
        aria-label="Friend's name"
      />
      <Input
        value={friend.email}
        onChange={(e) => friend.setEmail(e.target.value)}
        type="email"
        onKeyDown={preventSubmit}
        placeholder="Email (optional — for invite link)"
        aria-label="Friend's email"
      />
      <Input
        value={friend.phone}
        onChange={(e) => friend.setPhone(e.target.value)}
        type="tel"
        onKeyDown={preventSubmit}
        placeholder="Phone (optional — for WhatsApp)"
        aria-label="Friend's phone"
      />
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          onClick={friend.submit}
          disabled={friend.pending || friend.name.trim().length === 0}
        >
          {friend.pending ? 'Adding...' : 'Add friend'}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={copyInviteToClipboard}>
          {copied ? 'Invite link copied' : 'Copy invite link'}
        </Button>
      </div>
      {friend.error && <p className="text-[12px] text-rust">{friend.error}</p>}
    </div>
  );

  // Every participant's amount is part of the bill, including the payer's, so
  // the whole row set must add up to the total.
  const splitSumCents = participants.reduce((sum, p) => sum + totalCents(amounts[p.id] ?? ''), 0);
  const totalCentsValue = totalCents(totalAmount);
  const diff = totalCentsValue - splitSumCents;
  // A payer-only participant set has nothing to assign: the server rejects the
  // resulting 0.00 sum, so say why instead of surfacing that error.
  const noBorrowers = !participants.some((p) => p.id !== payerId);

  const payerName = participants.find((p) => p.id === payerId)?.name ?? 'You';
  const myShareCents = totalCents(amounts[currentUserId] ?? '');
  const others = participants.filter((p) => p.id !== currentUserId);
  const othersShareCents = others.reduce((sum, p) => sum + totalCents(amounts[p.id] ?? ''), 0);

  const balancePreview: string | null =
    payerId === currentUserId
      ? othersShareCents > 0
        ? others.length === 1
          ? `${others[0].name} will owe you ${formatMoney(othersShareCents / 100, currency)}`
          : `Others will owe you ${formatMoney(othersShareCents / 100, currency)}`
        : null
      : myShareCents > 0
        ? `You will owe ${payerName} ${formatMoney(myShareCents / 100, currency)}`
        : null;

  const canICoveredIt = participants.length === 2 && payerId === currentUserId;
  const canOtherCoveredIt = participants.length === 2 && payerId !== currentUserId;

  const previewTone =
    balancePreview === null ? null : payerId === currentUserId ? 'accent' : 'destructive';

  return (
    <form
      action={action}
      aria-busy={busy || undefined}
      inert={busy}
      className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_346px] lg:items-start"
    >
      {initialExpense && (
        <>
          <input type="hidden" name="expenseId" value={initialExpense.id} />
          {participants.map((person) => (
            <input key={person.id} type="hidden" name="participantIds" value={person.id} />
          ))}
        </>
      )}

      <div className="min-w-0 border-t-2 border-ink">
        <section className="border-b border-line py-5">
          <Label htmlFor="amount">Amount</Label>
          <div className="mt-2 flex items-baseline gap-3 border-b border-ink pb-2 focus-within:outline-2 focus-within:outline-offset-4 focus-within:outline-ink">
            <span className="text-[17px] text-ink-muted">{CURRENCIES[currency].symbol}</span>
            <input
              id="amount"
              name="amount"
              type="text"
              inputMode="decimal"
              placeholder="0.00"
              value={totalAmount}
              onChange={(e) => handleTotalChange(e.target.value)}
              required
              className="num min-w-0 flex-1 border-0 bg-transparent p-0 text-[52px] leading-none tracking-[-0.06em] text-tangerine outline-none placeholder:text-ink-muted/40"
            />
            <select
              name="currency"
              aria-label="Currency"
              value={currency}
              onChange={(e) => {
                const next = validateCurrency(e.target.value) ?? 'HKD';
                setCurrency(next);
                setRateInfo(null);
                setRateError(null);
                setRateLoading(next !== rateTarget);
              }}
              className="num shrink-0 border-0 bg-transparent py-1 text-[13px] text-ink-muted outline-none"
            >
              {Object.keys(CURRENCIES).map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
          </div>
          {rateLoading && (
            <p className="mt-2 text-[11px] text-ink-muted">Fetching exchange rate…</p>
          )}
          {rateError && <p className="mt-2 text-[11px] text-rust">{rateError}</p>}
          {rateInfo && (
            <p className="mt-2 text-[11px] text-ink-muted">
              Rate: 1 {CURRENCIES[rateInfo.from].name} = {rateInfo.rate}{' '}
              {CURRENCIES[rateInfo.to].name}
            </p>
          )}
        </section>

        <section className="border-b border-line py-5">
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_170px]">
            <div>
              <Label htmlFor="note">Description</Label>
              <Input
                id="note"
                name="note"
                type="text"
                placeholder="Dinner at the cafe"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                className="mt-2"
              />
            </div>
            <div>
              <Label htmlFor="occurredAt">Date</Label>
              <Input
                id="occurredAt"
                name="occurredAt"
                type="date"
                required
                max={dateMax || undefined}
                value={occurredAt || today}
                onChange={(e) => setOccurredAt(e.target.value)}
                className="mt-2"
              />
              <p className="mt-1 text-[10px] text-ink-muted">The day the money was spent.</p>
            </div>
          </div>
        </section>

        {!initialExpense && (
          <section className="border-b border-line py-5">
            <Label>Split with</Label>
            <div role="radiogroup" aria-label="Split with" className="mt-2 grid grid-cols-2 gap-2">
              <button
                type="button"
                role="radio"
                aria-checked={mode === 'group'}
                onClick={() => chooseMode('group')}
                className={`flex items-center justify-center rounded-[7px] px-3 py-2.5 text-[12.5px] font-semibold transition-colors ${
                  mode === 'group'
                    ? 'bg-ink text-paper'
                    : 'border border-line-strong text-ink-muted hover:bg-soft hover:text-ink'
                }`}
              >
                In a group
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={mode === 'direct'}
                onClick={() => chooseMode('direct')}
                className={`flex items-center justify-center rounded-[7px] px-3 py-2.5 text-[12.5px] font-semibold transition-colors ${
                  mode === 'direct'
                    ? 'bg-ink text-paper'
                    : 'border border-line-strong text-ink-muted hover:bg-soft hover:text-ink'
                }`}
              >
                Direct
              </button>
            </div>
          </section>
        )}

        {!initialExpense && mode === 'group' && (
          <section className="border-b border-line py-5">
            <Label htmlFor="groupId">Group</Label>
            <Select
              id="groupId"
              variant="compact"
              name="groupId"
              className="mt-2"
              value={selectedGroupId}
              onChange={(e) => selectGroup(e.target.value)}
            >
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name} · {g.memberCount} {g.memberCount === 1 ? 'member' : 'members'}
                </option>
              ))}
            </Select>
            <Label className="mt-4">Split with</Label>
            <p className="mt-1 text-[11px] text-ink-muted">
              Only ticked members are part of this expense. Group membership stays the same.
            </p>
            <div className="mt-3 max-h-56 divide-y divide-line overflow-y-auto border-y border-line">
              {groupMembers.map((m) => {
                const checked = selectedGroupUserIds.includes(m.id);
                const share = totalCents(amounts[m.id] ?? '') / 100;
                return (
                  <label
                    key={m.id}
                    className={`flex cursor-pointer items-center gap-3 py-2.5 text-[13px] transition-opacity ${
                      checked ? 'text-ink' : 'text-ink-muted opacity-50'
                    }`}
                  >
                    <input
                      type="checkbox"
                      name="participantId"
                      value={m.id}
                      checked={checked}
                      onChange={() => toggleGroupUser(m.id)}
                      className="size-4 accent-cobalt"
                    />
                    <PersonAvatar name={m.name} size="xs" />
                    <span className="min-w-0 flex-1 truncate">{m.name}</span>
                    {checked && (
                      <Money amount={share} currency={currency} className="text-[12px]" />
                    )}
                  </label>
                );
              })}
            </div>
          </section>
        )}

        {!initialExpense && mode === 'direct' && (
          <section className="border-b border-line py-5">
            <Label>Split with</Label>
            <p className="mt-1 text-[11px] text-ink-muted">
              You&apos;re included automatically. Select{' '}
              {selectedUsers.length === 0 ? '1+ friends' : 'more friends'} to split with.
            </p>

            {friends.length > 0 ? (
              <>
                <div className="mt-3 max-h-56 divide-y divide-line overflow-y-auto border-y border-line">
                  {friends.map((u) => {
                    const checked = selectedUsers.includes(u.id);
                    const share = totalCents(amounts[u.id] ?? '') / 100;
                    return (
                      <label
                        key={u.id}
                        className={`flex cursor-pointer items-center gap-3 py-2.5 text-[13px] transition-opacity ${
                          checked ? 'text-ink' : 'text-ink-muted opacity-50'
                        }`}
                      >
                        <input
                          type="checkbox"
                          name="participantId"
                          value={u.id}
                          checked={checked}
                          onChange={() => toggleUser(u.id)}
                          className="size-4 accent-cobalt"
                        />
                        <PersonAvatar name={u.name} size="xs" />
                        <span className="min-w-0 flex-1 truncate">{u.name}</span>
                        {checked && (
                          <Money amount={share} currency={currency} className="text-[12px]" />
                        )}
                      </label>
                    );
                  })}
                </div>
                {showAddFriend ? (
                  addFriendPanel
                ) : (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setShowAddFriend(true)}
                    className="mt-2 text-cobalt"
                  >
                    Add a friend by name
                  </Button>
                )}
              </>
            ) : (
              <div className="mt-3 border border-dashed border-line-strong px-4 py-5 text-center">
                <p className="text-[13px] font-medium text-ink">No one to split with yet</p>
                <p className="mt-1 text-[11px] text-ink-muted">
                  Add people on the People page, or add a friend by name below.
                </p>
                <div className="mt-3 text-left">{addFriendPanel}</div>
              </div>
            )}
          </section>
        )}

        <section className="border-b border-line py-5">
          <Label htmlFor="paidBy">Who paid?</Label>
          <Select
            id="paidBy"
            variant="compact"
            name="paidById"
            className="mt-2"
            value={payerId}
            onChange={(e) => {
              const next = e.target.value;
              setPayerId(next);
              // A payer change never rewrites custom amounts; an equal split
              // recalculates so extra cents start at the new payer.
              if (!customized) {
                setAmounts(equalParticipantAmounts(participantsRefresh(), totalAmount, next));
              }
            }}
          >
            {payerOptions.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </section>

        <section className="border-b border-line py-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <Label>Split</Label>
            <span className="text-[11px] text-ink-muted">
              Each amount is that person&apos;s share of the bill. Only the others owe {payerName}.
            </span>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {canICoveredIt && (
              <Button type="button" variant="outline" size="sm" onClick={presetICoveredIt}>
                I covered it
              </Button>
            )}
            {canOtherCoveredIt && (
              <Button type="button" variant="outline" size="sm" onClick={presetOtherCoveredIt}>
                {payerName} covered it
              </Button>
            )}
            <Button type="button" variant="ghost" size="sm" onClick={splitEquallyNow}>
              Split equally
            </Button>
          </div>
          <div className="mt-3 divide-y divide-line border-y border-line">
            {participants.map((p) => (
              <div key={p.id} className="flex items-center gap-3 py-2.5">
                <PersonAvatar name={p.name} size="sm" />
                <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{p.name}</span>
                {p.id === payerId && <span className="eyebrow text-sage">Paid</span>}
                <div className="flex items-baseline gap-1">
                  <span className="text-[11px] text-ink-muted">{CURRENCIES[currency].symbol}</span>
                  <input
                    name={`amount_${p.id}`}
                    type="text"
                    inputMode="decimal"
                    value={amounts[p.id] ?? ''}
                    onChange={(e) => handleAmountChange(p.id, e.target.value)}
                    placeholder="0.00"
                    aria-label={`${p.name}'s share`}
                    className="num w-24 border-0 bg-transparent p-0 text-right text-[13px] text-ink outline-none placeholder:text-ink-muted/40"
                  />
                </div>
                {initialExpense && (
                  <button
                    type="button"
                    onClick={() => removeParticipant(p.id)}
                    aria-label={`Remove ${p.name}`}
                    className="text-ink-muted transition-colors hover:text-rust"
                  >
                    <X className="size-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>

          {initialExpense && (
            <div className="mt-3 border border-line bg-soft p-3">
              <p className="eyebrow">Participants</p>
              {eligibleEditPeople.length > 0 ? (
                <div className="mt-2 flex items-center gap-2">
                  <Select
                    variant="compact"
                    aria-label="Add participant"
                    value={addPick}
                    onChange={(e) => setAddPick(e.target.value)}
                    className="min-w-0 flex-1"
                  >
                    <option value="">Choose someone to add</option>
                    {eligibleEditPeople.map((person) => (
                      <option key={person.id} value={person.id}>
                        {person.name}
                      </option>
                    ))}
                  </Select>
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => addParticipant(addPick)}
                    disabled={!addPick}
                  >
                    Add
                  </Button>
                </div>
              ) : (
                <p className="mt-1 text-[11px] text-ink-muted">
                  Everyone eligible is already included.
                </p>
              )}
              {removedParticipants.length > 0 && (
                <p className="mt-2 border border-rust/30 bg-rust/10 px-2.5 py-2 text-[11.5px] leading-snug text-rust">
                  Removing {removedParticipants.map((person) => person.name).join(', ')} is allowed.
                  Their share comes off this expense, so adjust the amounts to match the total. Any
                  payments already settled against it may move to another share or become credit.
                </p>
              )}
            </div>
          )}
          {balancePreview && (
            <p
              className={`mt-3 px-3 py-2 text-[12.5px] font-medium ${
                previewTone === 'accent' ? 'bg-sage/10 text-sage' : 'bg-rust/10 text-rust'
              }`}
            >
              {balancePreview}
            </p>
          )}
          {noBorrowers ? (
            <p className="mt-3 border border-line bg-soft px-3 py-2 text-[12px] text-ink-muted">
              There&apos;s nobody to share this with yet — add or invite someone first.
            </p>
          ) : diff !== 0 ? (
            <p className={`mt-3 text-[11px] ${diff > 0 ? 'text-ink-muted' : 'text-rust'}`}>
              {diff > 0
                ? `${formatAmount(diff)} left to assign — splits total ${formatAmount(
                    splitSumCents,
                  )} of ${formatAmount(totalCentsValue)}.`
                : `Splits total ${formatAmount(splitSumCents)} — that's ${formatAmount(
                    Math.abs(diff),
                  )} over the amount.`}
            </p>
          ) : null}
        </section>

        <div className="py-5">
          <FormError message={state && 'error' in state ? state.error : undefined} />
        </div>
      </div>

      <aside className="border-t-2 border-cobalt bg-tint p-5 lg:sticky lg:top-6">
        <div className="flex items-baseline justify-between gap-3">
          <span className="eyebrow text-cobalt">The split</span>
          <span className="num text-[10px] text-ink-muted">{participants.length} ways</span>
        </div>
        <p className="eyebrow mt-5">Each pays</p>
        <Money
          amount={totalCentsValue / 100 / Math.max(1, participants.length)}
          currency={currency}
          className="mt-1 block text-[29px] leading-none text-ink"
        />
        <div className="mt-5 divide-y divide-line border-y border-line">
          {participants.map((p) => (
            <div key={p.id} className="flex items-center gap-3 py-2.5">
              <PersonAvatar name={p.name} size="xs" />
              <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink">{p.name}</span>
              <span className="eyebrow">
                {p.id === currentUserId
                  ? 'You'
                  : initialExpense?.groupId || mode === 'group'
                    ? 'Group'
                    : 'Direct'}
              </span>
              <Money
                amount={totalCents(amounts[p.id] ?? '') / 100}
                currency={currency}
                className="text-[13px] text-ink"
              />
            </div>
          ))}
        </div>
        <div className="mt-3 flex items-baseline justify-between gap-2 text-[11px] text-ink-muted">
          <span>Total</span>
          <Money amount={totalCentsValue / 100} currency={currency} className="text-[11px]" />
        </div>
        <p className="mt-1 text-[10px] leading-snug text-ink-muted">
          Remainder cents are assigned automatically when the split doesn&apos;t divide evenly.
        </p>

        {rateInfo && (
          <>
            <input type="hidden" name="rate" value={String(rateInfo.rate)} />
            <input type="hidden" name="rateCurrency" value={rateInfo.from} />
          </>
        )}

        <Button type="submit" disabled={busy || noBorrowers || diff !== 0} className="mt-5 w-full">
          {initialExpense
            ? busy
              ? 'Saving changes...'
              : 'Save changes'
            : busy
              ? 'Splitting...'
              : 'Save expense'}
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="mt-2 w-full"
          disabled={busy}
          onClick={() => router.push(returnTo)}
        >
          Cancel
        </Button>
      </aside>
    </form>
  );
}
