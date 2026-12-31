'use server';

import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { getCurrentUser } from '@/lib/auth';
import { getPairBalances } from '@/lib/balances';
import {
  countPendingClaims,
  listPendingClaims,
  lockAndPlanClaimSelfShareNormalizations,
  mergeGhostIntoUser,
  syncPendingClaims,
} from '@/lib/claims';
import db from '@/lib/db';
import { Prisma } from '@/lib/generated/prisma/client';
import { resolveInvitesForEmail } from '@/lib/invites';
import { createServerClient } from '@/lib/supabase';
import { type Currency, validateCurrency } from '@/lib/currencies';
import { isFutureExpenseDate, parseExpenseDate } from '@/lib/expense-date';
import { canManageExpense, expenseManageWhere } from '@/lib/expense-access';
import { lockExpenseForWrite } from '@/lib/expense-locks';
import { ineligibleNewParticipants, normalizeParticipantIds } from '@/lib/expense-participants';
import { fetchExchangeRateServer } from '@/lib/rates-server';
import type { GroupCurrencyRate } from '@/lib/group-currency';
import type { GroupConvertedPlanUnavailable } from '@/lib/group-converted-plan';
import {
  createCachedRateFetch,
  prefetchGroupConvertedRates,
  resolveGroupConvertedPlanWithRates,
} from '@/lib/group-converted-plan-server';
import { buildGroupPlanShareSnapshot, type GroupPlanView } from '@/lib/group-plan-share';
import { createShareToken } from '@/lib/group-plan-share-queries';
import { lockGroupForMemberWrite, lockGroupForWrite } from '@/lib/group-locks';
import { loadGroupLedgerData, loadGroupLedgersForUser } from '@/lib/group-ledger-queries';
import { canManageGroup, isAccountBackedMember } from '@/lib/group-roles';
import { validatePhone } from '@/lib/auth-validation';
import { parsePaymentDetails } from '@/lib/payments';
import { parsePeopleSearchInput } from '@/lib/people-search';
import { addContact } from '@/lib/users';
import { EMAIL_RE } from '@/lib/auth-validation';
import { validateSettlementEditInput, validateSettlementInput } from '@/lib/settlement-input';
import { affectedPairsForExpense, affectedPairsForExpenses } from '@/lib/settlement-pairs';
import { groupSettleAllTargets, type SettleTarget } from '@/lib/settlement-targets';
import { planSettlementUnwind } from '@/lib/settlement-unwind';
import { summarizePairCredits } from '@/lib/outstanding';
import { rebuildPairAllocations, resetPayerSelfSplit, toCents } from '@/lib/settlements';

/** One wording for every owner-only rejection, so the UI can surface it verbatim. */
function ownerOnly(action: string) {
  return { ok: false as const, error: `Only the group owner can ${action}.` };
}

function convertedPlanUnavailableError(converted: GroupConvertedPlanUnavailable): string {
  if (converted.reason === 'missing-rates') {
    return `Converted plan unavailable — missing rate for ${converted.missingCurrencies.join(', ')}.`;
  }
  return 'Converted plan unavailable — clear legacy group payments in another currency first.';
}

/**
 * Prefetch fallback FX rates for one group before a locked transaction. The
 * unlocked read is scoped to the viewer's membership so non-members trigger no
 * lookups; the locked transaction rechecks access and recomputes from these
 * rates without any network I/O.
 */
async function prefetchRatesForGroup(
  groupId: string,
  userId: string,
): Promise<Map<string, GroupCurrencyRate | null>> {
  const data = await loadGroupLedgerData(db, groupId, { memberId: userId });
  if (!data) return new Map();
  return prefetchGroupConvertedRates(data);
}

function buildExpenseSplits(
  formData: FormData,
  participantIds: string[],
  payerId: string,
  totalCents: Prisma.Decimal,
): { splits: { userId: string; amount: Prisma.Decimal }[] } | { error: string } {
  if (!participantIds.includes(payerId)) {
    return { error: 'The payer must be part of this expense.' };
  }

  // Natural shares include the payer's own share, but an expense still needs
  // someone to owe the payer. Keep the no-solo compatibility rule here, before
  // any write.
  if (!participantIds.some((id) => id !== payerId)) {
    return { error: 'Choose at least one person to split with.' };
  }

  // Read each participant's amount; splits must match the total exactly.
  const splits: { userId: string; amount: Prisma.Decimal }[] = [];
  let splitCents = new Prisma.Decimal(0);

  for (const participantId of participantIds) {
    const raw = (formData.get(`amount_${participantId}`) as string) || '';
    const cents = new Prisma.Decimal(raw || '0').times(100).round();
    if (cents.lt(0)) {
      return { error: 'Splits cannot be negative.' };
    }
    splits.push({ userId: participantId, amount: cents.dividedBy(100) });
    splitCents = splitCents.plus(cents);
  }

  if (!splitCents.equals(totalCents)) {
    return {
      error: `Splits must add up to ${totalCents.dividedBy(100).toFixed(2)}. They total ${splitCents
        .dividedBy(100)
        .toFixed(2)}.`,
    };
  }

  return { splits };
}

export async function createExpense(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) {
    redirect('/login');
  }

  const groupId = (formData.get('groupId') as string) || null;
  const rawAmount = formData.get('amount') as string;
  const note = (formData.get('note') as string)?.trim() || null;
  const payerId = (formData.get('paidById') as string) || user.id;
  const currencyCode = validateCurrency(formData.get('currency') as string) ?? 'HKD';
  const rawRate = formData.get('rate') as string | null;
  const rawRateCurrency = formData.get('rateCurrency') as string | null;

  const amount = new Prisma.Decimal(rawAmount || '0');
  if (amount.lte(0)) {
    return { error: 'Enter an amount greater than zero.' };
  }
  const totalCents = amount.times(100);

  const occurredAtValue = (formData.get('occurredAt') as string) ?? '';
  const occurredAt = parseExpenseDate(occurredAtValue);
  if (!occurredAt) return { error: 'Choose the date the expense happened.' };
  if (isFutureExpenseDate(occurredAtValue)) {
    return { error: 'The date cannot be in the future.' };
  }

  let directSplits: { userId: string; amount: Prisma.Decimal }[] = [];

  if (!groupId) {
    const participantIds = (formData.getAll('participantId') as string[]).filter(Boolean);
    const contactLinks = await db.contact.findMany({
      where: { ownerId: user.id, contactId: { in: participantIds } },
      select: { contactId: true },
    });
    const contactIds = new Set(contactLinks.map((c) => c.contactId));
    const unique = [user.id, ...participantIds.filter((id) => contactIds.has(id))];
    if (unique.length < 2) {
      return { error: 'Choose at least one person to split with.' };
    }
    const validUsers = await db.user.findMany({
      where: { id: { in: unique }, deletedAt: null },
      select: { id: true },
    });
    const finalParticipantIds = validUsers.map((u) => u.id);
    const built = buildExpenseSplits(formData, finalParticipantIds, payerId, totalCents);
    if ('error' in built) return { error: built.error };
    directSplits = built.splits;
  }

  const viewer = await db.user.findUnique({
    where: { id: user.id },
    select: { currency: true },
  });
  const homeCurrency = (viewer?.currency ?? 'HKD') as string;

  // Direct expenses keep the creator's home currency as their rate target.
  let directRate: string | null = null;
  let directRateCurrency: string | null = null;

  if (!groupId && currencyCode !== homeCurrency) {
    if (rawRate) {
      directRate = rawRate;
      directRateCurrency = rawRateCurrency;
    } else {
      const rateResult = await fetchExchangeRateServer(currencyCode, homeCurrency as Currency);
      if ('error' in rateResult) {
        return { error: rateResult.error };
      }
      directRate = String(rateResult.rate);
      directRateCurrency = currencyCode;
    }
  }

  // The insert and the rebuilt projection commit together: a new split can
  // absorb credit from an existing direct payment, so its pair is rebuilt in
  // the same transaction. Group expenses are pooled in the group ledger and
  // produce no pair rebuilds; the 20s budget covers remote pooled rebuilds.
  const result = await db.$transaction(
    async (tx) => {
      let splits = directSplits;
      let rate = directRate;
      let rateCurrency = directRateCurrency;
      let rateToCurrency = directRate ? homeCurrency : null;

      if (groupId) {
        const locked = await lockGroupForMemberWrite(tx, groupId, user.id);
        if (!locked.ok) return locked;
        if (locked.group.archivedAt) {
          return {
            ok: false as const,
            error: 'This group is archived. Unarchive it to add expenses.',
          };
        }

        // Read members after the group lock so a member added before the lock is
        // visible, and reject a participant set that only matched stale members.
        const group = await tx.group.findFirst({
          where: { id: groupId, deletedAt: null },
          include: { members: { select: { userId: true } } },
        });
        if (!group) {
          return { ok: false as const, error: 'Group not found.' };
        }

        // Group expenses target the group's shared currency. The target comes
        // from the locked group row (never the client) so it stays consistent
        // with the ledger; the server rate lookup runs under the group lock.
        const targetCurrency = validateCurrency(group.sharedCurrency) ?? 'HKD';
        if (currencyCode !== targetCurrency) {
          const rateResult = await fetchExchangeRateServer(currencyCode, targetCurrency);
          if ('error' in rateResult) {
            return { ok: false as const, error: rateResult.error };
          }
          rate = String(rateResult.rate);
          rateCurrency = currencyCode;
          rateToCurrency = targetCurrency;
        } else {
          rate = null;
          rateCurrency = null;
          rateToCurrency = null;
        }

        // A group expense can involve any subset of current members; legacy callers
        // with no participantIds still split across the whole group.
        const memberIds = group.members.map((m) => m.userId);
        const submittedIds = (formData.getAll('participantId') as string[]).filter(Boolean);
        let finalParticipantIds: string[];
        if (submittedIds.length === 0) {
          finalParticipantIds = memberIds;
        } else {
          const memberSet = new Set(memberIds);
          if (submittedIds.some((id) => !memberSet.has(id))) {
            return {
              ok: false as const,
              error: 'Everyone on a group expense must be a member of the group.',
            };
          }
          finalParticipantIds = memberIds.filter((id) => submittedIds.includes(id));
        }

        const built = buildExpenseSplits(formData, finalParticipantIds, payerId, totalCents);
        if ('error' in built) return { ok: false as const, error: built.error };
        splits = built.splits;
      }

      const expense = await tx.expense.create({
        data: {
          groupId,
          paidById: payerId,
          amount,
          currency: currencyCode,
          rate,
          rateCurrency,
          rateToCurrency,
          note,
          occurredAt,
          splits: { create: splits },
        },
        include: { splits: { select: { userId: true } } },
      });

      for (const [userAId, userBId] of affectedPairsForExpense(expense)) {
        await rebuildPairAllocations(tx, userAId, userBId);
      }
      return { ok: true as const };
    },
    { timeout: 20_000 },
  );
  if (!result.ok) return { error: result.error };

  revalidatePath('/dashboard');
  revalidatePath('/people');
  if (groupId) {
    revalidatePath(`/people/${groupId}`);
  }

  return { ok: true as const };
}

export async function addFriend(formData: FormData) {
  const user = await getCurrentUser();
  if (!user) {
    redirect('/login');
  }

  const name = (formData.get('name') as string) ?? '';
  const email = (formData.get('email') as string) || null;
  const phone = (formData.get('phone') as string) || null;

  const result = await addContact({ ownerId: user.id, name, email, phone });
  revalidatePath('/people');
  return result;
}

/**
 * Look up someone who already has a Stewards account by the exact email or
 * phone the viewer already knows. Names are not searchable — see
 * `lib/people-search.ts`.
 */
export async function findPerson(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');

  const query = parsePeopleSearchInput((formData.get('query') as string) ?? '');
  if (query.kind === 'invalid') {
    return { error: 'Search by full phone number or exact email address.' };
  }

  let matches: { id: string; name: string }[] = [];

  if (query.kind === 'email') {
    if (user.email && query.email === user.email.toLowerCase()) {
      return { error: "That's your own email." };
    }
    const found = await db.user.findFirst({
      where: {
        email: { equals: query.email, mode: 'insensitive' },
        isRegistered: true,
        deletedAt: null,
        id: { not: user.id },
      },
      select: { id: true, name: true },
    });
    matches = found ? [found] : [];
  } else {
    matches = await db.$queryRaw<{ id: string; name: string }[]>`
      SELECT id, name FROM "User"
      WHERE "isRegistered" = true
        AND "deletedAt" IS NULL
        AND id <> ${user.id}
        AND RIGHT(REGEXP_REPLACE(COALESCE(phone, ''), '[^0-9]', '', 'g'), LENGTH(${query.digits})) = ${query.digits}
      LIMIT 2
    `;
  }

  if (matches.length === 0) {
    return { error: 'No one on Stewards matches that. Add them as a person, or send an invite.' };
  }
  if (matches.length > 1) {
    return { error: 'That number matches more than one person. Include the country code.' };
  }

  const person = matches[0];
  const contact = await db.contact.findUnique({
    where: { ownerId_contactId: { ownerId: user.id, contactId: person.id } },
    select: { id: true },
  });

  return { person: { id: person.id, name: person.name, isContact: contact !== null } };
}

export async function addExistingContact(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');

  const contactId = (formData.get('contactId') as string) ?? '';
  if (!contactId) return { error: 'Person not found.' };

  const target = await db.user.findFirst({
    where: { id: contactId, isRegistered: true, deletedAt: null },
    select: { id: true },
  });
  if (!target || target.id === user.id) {
    return { error: 'Person not found.' };
  }

  await db.contact.upsert({
    where: { ownerId_contactId: { ownerId: user.id, contactId: target.id } },
    create: { ownerId: user.id, contactId: target.id },
    update: {},
  });

  revalidatePath('/people');
  return { added: true as const, contactId: target.id };
}

export async function removeContact(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) {
    redirect('/login');
  }

  const contactId = formData.get('contactId') as string;

  const result = await db.contact.deleteMany({
    where: { ownerId: user.id, contactId },
  });

  if (result.count === 0) {
    return { error: 'Contact not found.' };
  }

  revalidatePath('/people');
}

export async function deleteGroup(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) {
    redirect('/login');
  }

  const groupId = formData.get('groupId') as string;
  const prefetchedRates = await prefetchRatesForGroup(groupId, user.id);

  const result = await db.$transaction(
    async (tx) => {
      const locked = await lockGroupForMemberWrite(tx, groupId, user.id);
      if (!locked.ok) return locked;
      if (!canManageGroup(locked.role)) return ownerOnly('delete this group');
      if (locked.group.archivedAt) {
        return { ok: false as const, error: 'Unarchive this group to delete it.' };
      }

      // Read the simplified ledger after the group lock: a concurrent expense or
      // payment write either commits first (and is visible here) or rejects
      // after this delete. Deletion is allowed only when the plan is square; if
      // conversion is unavailable, the native plan (including legacy native
      // payments) is the squareness guard so settled legacy groups are not wedged.
      const data = await loadGroupLedgerData(tx, groupId);
      if (!data) {
        return { ok: false as const, error: 'Group not found.' };
      }
      const { converted } = resolveGroupConvertedPlanWithRates(data, prefetchedRates);
      const openRows = converted.ok ? converted.plan : converted.nativePlan;
      if (openRows.length > 0) {
        return { ok: false as const, error: 'Settle up before deleting this group.' };
      }

      await tx.group.update({
        where: { id: groupId },
        data: { deletedAt: new Date() },
      });
      await tx.groupPlanShare.updateMany({
        where: { groupId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      return { ok: true as const };
    },
    { timeout: 20_000 },
  );
  if (!result.ok) return { error: result.error };

  revalidatePath('/people');
  revalidatePath('/dashboard');
}

export async function deleteExpense(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) {
    redirect('/login');
  }

  const expenseId = formData.get('expenseId') as string;

  const expense = await db.expense.findFirst({
    where: {
      id: expenseId,
      deletedAt: null,
      ...expenseManageWhere(user.id),
    },
    select: {
      groupId: true,
      paidById: true,
      splits: { select: { userId: true } },
    },
  });

  if (!expense) {
    return { error: 'Expense not found.' };
  }

  // Pairs first, mutation second: the rebuild must see the expense as deleted.
  // Group expenses are pooled in the group ledger and yield no pair rebuilds.
  const pairs = affectedPairsForExpense(expense);

  const result = await db.$transaction(
    async (tx) => {
      if (expense.groupId) {
        const locked = await lockGroupForWrite(tx, expense.groupId);
        if (!locked.ok) return locked;
        if (!(await canManageExpense(tx, expense, user.id))) {
          return { ok: false as const, error: 'Expense not found.' };
        }
        if (locked.group.archivedAt) {
          return {
            ok: false as const,
            error: 'This group is archived. Unarchive it to delete expenses.',
          };
        }
      }

      // Soft delete only: the ledger can be corrected later, and the splits stay
      // behind so the rebuild can release what this pair was holding.
      await tx.expense.update({
        where: { id: expenseId },
        data: { deletedAt: new Date() },
      });

      for (const [userAId, userBId] of pairs) {
        await rebuildPairAllocations(tx, userAId, userBId);
      }
      return { ok: true as const };
    },
    { timeout: 20_000 },
  );
  if (!result.ok) return { error: result.error };

  revalidatePath('/dashboard');
  revalidatePath('/people');
  if (expense.groupId) {
    revalidatePath(`/people/${expense.groupId}`);
  }
}

// Marks one share of an expense as repaid by recording a settlement pinned to
// that split. The borrower settles their own share; the payer can record that a
// borrower paid them by naming that borrower's split.
export async function settleExpense(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) {
    redirect('/login');
  }

  const expenseId = formData.get('expenseId') as string;

  const expense = await db.expense.findFirst({
    where: {
      id: expenseId,
      deletedAt: null,
      // The payer or a participant may act on this expense.
      OR: [{ paidById: user.id }, { splits: { some: { userId: user.id } } }],
      AND: [{ OR: [{ groupId: null }, { group: { deletedAt: null } }] }],
    },
    select: {
      groupId: true,
      paidById: true,
      currency: true,
      splits: { select: { id: true, userId: true, amount: true, settledAmount: true } },
    },
  });

  if (!expense) {
    return { error: 'Nothing to settle on this expense.' };
  }
  if (expense.groupId) {
    return { error: 'Group expenses settle through the group plan.' };
  }

  // Determine which split to settle: borrower settles their own, payer settles
  // the borrower's (named by `splitUserId`).
  const splitUserId =
    expense.paidById === user.id ? (formData.get('splitUserId') as string) || user.id : user.id;

  const split = expense.splits.find((row) => row.userId === splitUserId);
  // Paying yourself is not a payment, so the payer's own share is never a target.
  if (!split || splitUserId === expense.paidById) {
    return { error: 'Nothing to settle on this expense.' };
  }

  // Outstanding is projected from the ledger, never re-derived from `settledAt`.
  // This read is a fast path only: the authoritative one happens after the lock
  // below, because two overlapping taps would both see the pre-rebuild value.
  const outstanding = split.amount.minus(split.settledAmount);
  if (outstanding.lte(0)) {
    return { error: 'Nothing to settle on this expense.' };
  }

  const result = await db.$transaction(
    async (tx) => {
      // Same rows and order as `rebuildPairAllocations`' lock, so the rebuild
      // below re-enters them in the same order instead of creating a cycle. A
      // second tap queues here, then reads the projection the first one committed
      // and finds nothing left to pay.
      await tx.$queryRaw`
        SELECT id FROM "ExpenseSplit"
        WHERE "userId" IN (${splitUserId}, ${expense.paidById})
        ORDER BY id
        FOR UPDATE
      `;

      const fresh = await tx.expenseSplit.findUnique({
        where: { id: split.id },
        select: {
          amount: true,
          settledAmount: true,
          expense: { select: { paidById: true } },
        },
      });
      if (!fresh) return { ok: true as const };

      // A concurrent edit can move the creditor after the outer read. A payment
      // against the stale payer would point at the wrong pair, and the tapped
      // share may now be the payer's own (a self-share is never settleable).
      if (fresh.expense.paidById !== expense.paidById || fresh.expense.paidById === splitUserId) {
        return { ok: false as const };
      }

      const stillOwed = fresh.amount.minus(fresh.settledAmount);
      if (stillOwed.lte(0)) return { ok: true as const };

      await writeSettlement(tx, {
        fromUserId: splitUserId,
        toUserId: expense.paidById,
        amountCents: toCents(stillOwed),
        currency: expense.currency,
        occurredAt: new Date(),
        note: null,
        // Pin the payment so it clears the tapped share, not the oldest one.
        pinnedSplitId: split.id,
        requestId: null,
        actorId: user.id,
      });
      return { ok: true as const };
    },
    { timeout: 20_000 },
  );
  if (!result.ok) return { error: 'Nothing to settle on this expense.' };

  revalidatePath('/dashboard');
  revalidatePath('/people');
  revalidatePath('/expenses');
  if (expense.groupId) {
    revalidatePath(`/people/${expense.groupId}`);
  }
}

// Reverts a mistaken 'Mark paid' by removing the payments that funded the share.
// A payment may have covered several shares, so this reopens all of them and
// reports that scope back to the caller.
export async function unsettleExpense(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) {
    redirect('/login');
  }
  const expenseId = formData.get('expenseId') as string;
  const expense = await db.expense.findFirst({
    where: {
      id: expenseId,
      deletedAt: null,
      OR: [{ paidById: user.id }, { splits: { some: { userId: user.id } } }],
      AND: [{ OR: [{ groupId: null }, { group: { deletedAt: null } }] }],
    },
    select: {
      groupId: true,
      paidById: true,
      splits: { select: { id: true, userId: true } },
    },
  });
  if (!expense) {
    return { error: 'Nothing to un-settle on this expense.' };
  }
  if (expense.groupId) {
    return { error: 'Group expenses settle through the group plan.' };
  }

  // Determine which split to un-settle: borrower own, payer the borrower's.
  const splitUserId =
    expense.paidById === user.id ? (formData.get('splitUserId') as string) || user.id : user.id;

  const split = expense.splits.find((row) => row.userId === splitUserId);
  // Paying yourself is not a payment, so the payer's own share has nothing to
  // un-settle either — even when its natural amount is non-zero.
  if (!split || splitUserId === expense.paidById) {
    return { error: 'Nothing to un-settle on this expense.' };
  }

  const result = await db.$transaction(
    async (tx) => {
      // Same rows and order as the rebuild lock, so a concurrent payer edit or
      // rebuild cannot interleave with the read below. The rebuild re-enters
      // these rows in the same order.
      await tx.$queryRaw`
        SELECT id FROM "ExpenseSplit"
        WHERE "userId" IN (${splitUserId}, ${expense.paidById})
        ORDER BY id
        FOR UPDATE
      `;

      const before = await tx.expenseSplit.findUnique({
        where: { id: split.id },
        select: { amount: true, settledAmount: true, expense: { select: { paidById: true } } },
      });
      if (!before) {
        return null;
      }

      // A concurrent payer edit can turn the tapped split into a self-share or
      // move the creditor. Re-check after the read; the rebuild below uses this
      // fresh payer, never the outer read.
      if (before.expense.paidById !== expense.paidById || before.expense.paidById === splitUserId) {
        return null;
      }

      // The active payments that funded this share.
      const links = await tx.settlementAllocation.findMany({
        where: { splitId: split.id, settlement: { deletedAt: null } },
        select: { settlementId: true },
      });
      const fundingIds = [...new Set(links.map((row) => row.settlementId))];
      if (fundingIds.length === 0) {
        return null;
      }

      const settlements = await tx.settlement.findMany({
        where: { id: { in: fundingIds }, deletedAt: null },
        select: {
          id: true,
          amount: true,
          currency: true,
          occurredAt: true,
          note: true,
          fromUserId: true,
          toUserId: true,
          pinnedSplitId: true,
          deletedAt: true,
        },
      });
      if (settlements.length === 0) {
        return null;
      }

      // Everything those payments cover, so the reversal's scope is reported
      // instead of guessed.
      const allocations = await tx.settlementAllocation.findMany({
        where: { settlementId: { in: settlements.map((settlement) => settlement.id) } },
        select: { settlementId: true, splitId: true },
      });

      const plan = planSettlementUnwind({
        splitId: split.id,
        allocations,
        settlements: settlements.map((settlement) => ({
          id: settlement.id,
          amountCents: toCents(settlement.amount),
        })),
      });
      if (plan.settlementsClosed === 0) {
        return null;
      }

      const closing = new Set(plan.settlementIds);
      const toClose = settlements.filter((settlement) => closing.has(settlement.id));

      const deletedAt = new Date();
      for (const settlement of toClose) {
        const deleted = await tx.settlement.update({
          where: { id: settlement.id },
          data: { deletedAt },
        });

        await tx.ledgerEvent.create({
          data: {
            actorId: user.id,
            action: 'settlement.deleted',
            entity: 'Settlement',
            entityId: settlement.id,
            before: settlementSnapshot(settlement),
            after: settlementSnapshot(deleted),
          },
        });
      }

      await rebuildPairAllocations(tx, before.expense.paidById, splitUserId);

      // The rebuild re-applies the remaining payments and any pair credit, so the
      // share is only open again if its projection actually moved. Never report
      // success from the pre-rebuild state.
      const after = await tx.expenseSplit.findUnique({
        where: { id: split.id },
        select: { amount: true, settledAmount: true },
      });
      const reopened =
        after !== null &&
        after.settledAmount.lt(before.settledAmount) &&
        after.amount.minus(after.settledAmount).gt(0);

      // Both sides of every closed payment: each may own a split that reopened.
      const parties = new Set<string>();
      for (const settlement of toClose) {
        parties.add(settlement.fromUserId);
        parties.add(settlement.toUserId);
      }

      // Every expense whose share was released, so its group page is refreshed
      // too. This includes the tapped expense, which always has a closed
      // allocation.
      const releasedSplitIds = [
        ...new Set(
          allocations
            .filter((allocation) => closing.has(allocation.settlementId))
            .map((allocation) => allocation.splitId),
        ),
      ];
      const releasedSplits = await tx.expenseSplit.findMany({
        where: { id: { in: releasedSplitIds } },
        select: { expense: { select: { groupId: true } } },
      });
      const groupIds = [
        ...new Set(
          releasedSplits
            .map((row) => row.expense.groupId)
            .filter((groupId): groupId is string => groupId !== null),
        ),
      ];

      return { plan, reopened, parties: [...parties], groupIds };
    },
    { timeout: 20_000 },
  );

  if (!result) {
    return { error: 'Nothing to un-settle on this expense.' };
  }

  revalidatePath('/dashboard');
  revalidatePath('/people');
  revalidatePath('/expenses');
  for (const groupId of result.groupIds) {
    revalidatePath(`/people/${groupId}`);
  }
  for (const partyId of result.parties) {
    revalidatePath(`/people/${partyId}`);
  }

  return {
    ok: true,
    reopened: result.reopened,
    allocationsReleased: result.plan.allocationsReleased,
    settlementsClosed: result.plan.settlementsClosed,
    amountReversedCents: result.plan.amountReversedCents,
    otherSplitsReleased: result.plan.otherSplitsReleased,
  };
}

// Marks every one of the current user's outstanding debts as repaid in one go:
// one settlement per creditor and currency, allocated oldest-first.
export async function settleAll() {
  const user = await getCurrentUser();
  if (!user) {
    redirect('/login');
  }

  const occurredAt = new Date();

  // Prefetch fallback FX rates for the viewer's groups before taking any group
  // locks: the locked transaction recomputes from these rates and never waits on
  // the network while holding locks.
  const prefetchLedgers = await loadGroupLedgersForUser(user.id);
  const fetchRate = createCachedRateFetch();
  const prefetchedRatesByGroup = new Map<string, Map<string, GroupCurrencyRate | null>>();
  await Promise.all(
    prefetchLedgers.map(async (ledger) => {
      prefetchedRatesByGroup.set(ledger.id, await prefetchGroupConvertedRates(ledger, fetchRate));
    }),
  );

  const { settledGroupIds, skippedGroupNames } = await db.$transaction(
    async (tx) => {
      // Lock the viewer's active groups in sorted id order before reading their
      // ledgers. Two taps queue on the group row and the second recomputes an
      // already-square plan, so it writes nothing.
      const groups = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "Group"
        WHERE "deletedAt" IS NULL
          AND id IN (SELECT "groupId" FROM "GroupMember" WHERE "userId" = ${user.id})
        ORDER BY id
        FOR UPDATE
      `;
      const groupIds: string[] = [];
      const skippedGroups: string[] = [];
      for (const { id } of groups) {
        const data = await loadGroupLedgerData(tx, id);
        if (!data) continue;
        const { converted } = resolveGroupConvertedPlanWithRates(
          data,
          prefetchedRatesByGroup.get(id) ?? new Map(),
        );
        if (!converted.ok) {
          // Only report a skip when the viewer actually has a native debt the
          // unavailable converted view prevented us from settling.
          if (converted.nativePlan.some((row) => row.debtorId === user.id)) {
            skippedGroups.push(data.name);
          }
          continue;
        }
        for (const row of converted.plan) {
          if (row.debtorId !== user.id) continue;
          await writeGroupSettlement(tx, {
            fromUserId: user.id,
            toUserId: row.creditorId,
            amountCents: row.amountCents,
            currency: data.sharedCurrency,
            occurredAt,
            note: null,
            groupId: id,
            actorId: user.id,
          });
          if (!groupIds.includes(id)) groupIds.push(id);
        }
      }

      // Lock the viewer's splits before re-reading them. Two taps overlap
      // otherwise: both read the pre-rebuild outstanding amount and both write,
      // and the second payment allocates to nothing and becomes invisible credit.
      // The second request queues here, then reads the first one's projections
      // and finds nothing left to do.
      await tx.$queryRaw`
        SELECT id FROM "ExpenseSplit"
        WHERE "userId" = ${user.id}
        ORDER BY id
        FOR UPDATE
      `;

      const splits = await tx.expenseSplit.findMany({
        where: {
          userId: user.id,
          amount: { gt: 0 },
          expense: {
            deletedAt: null,
            groupId: null,
            paidById: { not: user.id },
          },
        },
        select: {
          id: true,
          amount: true,
          settledAmount: true,
          expense: {
            select: { paidById: true, currency: true, occurredAt: true, createdAt: true },
          },
        },
      });

      const targets: SettleTarget[] = [];
      for (const split of splits) {
        const amountCents = toCents(split.amount.minus(split.settledAmount));
        if (amountCents <= 0) continue;
        targets.push({
          creditorId: split.expense.paidById,
          currency: split.expense.currency,
          splitId: split.id,
          amountCents,
          // The expense date is the ledger date; legacy rows fall back to creation.
          occurredAt: split.expense.occurredAt ?? split.expense.createdAt,
          createdAt: split.expense.createdAt,
        });
      }

      // Money already handed over that no split is waiting for, per creditor and
      // currency. Sizing a payment from `amount - settledAmount` alone would record
      // a transfer the user never had to make and immediately re-create credit.
      const creditRows = await tx.settlement.findMany({
        where: { deletedAt: null, fromUserId: user.id, groupId: null },
        select: {
          fromUserId: true,
          toUserId: true,
          currency: true,
          amount: true,
          occurredAt: true,
          allocations: { select: { amount: true } },
        },
      });
      const creditCents = new Map(
        summarizePairCredits(user.id, creditRows)
          .filter((credit) => credit.inViewersFavor)
          .map((credit) => [
            // Ids are UUIDs, so a NUL separator cannot collide with a real key.
            `${credit.counterpartyId}\u0000${credit.currency}`,
            toCents(credit.amount),
          ]),
      );

      for (const group of groupSettleAllTargets(targets)) {
        const credit = creditCents.get(`${group.creditorId}\u0000${group.currency}`) ?? 0;
        const amountCents = Math.max(group.amountCents - credit, 0);
        if (amountCents === 0) {
          // Existing credit already covers this pair: let the rebuild apply it to
          // the open splits instead of recording a payment nobody had to make.
          await rebuildPairAllocations(tx, user.id, group.creditorId);
          continue;
        }

        await writeSettlement(tx, {
          fromUserId: user.id,
          toUserId: group.creditorId,
          amountCents,
          currency: group.currency,
          occurredAt,
          note: null,
          // No pin: the whole group allocates oldest-first across the pair.
          pinnedSplitId: null,
          requestId: null,
          actorId: user.id,
        });
      }
      return { settledGroupIds: groupIds, skippedGroupNames: skippedGroups };
    },
    { timeout: 20_000 },
  );

  revalidatePath('/dashboard');
  revalidatePath('/people');
  revalidatePath('/expenses');
  for (const groupId of settledGroupIds) {
    revalidatePath(`/people/${groupId}`);
  }
  return { ok: true as const, skippedGroupNames };
}

// --- Settlement ledger -------------------------------------------------------
// A settlement is a payment between two people. Allocations and
// `ExpenseSplit.settledAmount` are projections: every mutation below rebuilds
// the affected pair inside its own transaction, then appends a `LedgerEvent`.
// `LedgerEvent` is audit-only and never participates in balance math.

type SettlementSnapshotRow = {
  amount: Prisma.Decimal;
  currency: string;
  occurredAt: Date;
  note: string | null;
  fromUserId: string;
  toUserId: string;
  pinnedSplitId: string | null;
  groupId?: string | null;
  deletedAt: Date | null;
};

/** JSON-safe audit snapshot; dates are ISO strings and money is exact text. */
function settlementSnapshot(row: SettlementSnapshotRow): Prisma.InputJsonObject {
  return {
    amount: row.amount.toFixed(2),
    currency: row.currency,
    occurredAt: row.occurredAt.toISOString(),
    note: row.note,
    fromUserId: row.fromUserId,
    toUserId: row.toUserId,
    pinnedSplitId: row.pinnedSplitId,
    groupId: row.groupId ?? null,
    deletedAt: row.deletedAt?.toISOString() ?? null,
  };
}

/**
 * Refreshes both parties' pair pages (the path is viewer-scoped, so each side
 * has its own) plus the group page when the settlement belongs to one.
 */
function revalidateSettlementPaths(userIds: string[], groupId: string | null) {
  revalidatePath('/dashboard');
  revalidatePath('/expenses');
  revalidatePath('/people');
  for (const userId of new Set(userIds)) {
    revalidatePath(`/people/${userId}`);
  }
  if (groupId) {
    revalidatePath(`/people/${groupId}`);
  }
}

/** Prisma's unique-constraint code; used for idempotent `requestId` retries. */
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === 'P2002'
  );
}

type WriteSettlementInput = {
  fromUserId: string;
  toUserId: string;
  amountCents: number;
  currency: string;
  occurredAt: Date;
  note: string | null;
  /** Split this payment clears first, when still eligible. */
  pinnedSplitId: string | null;
  requestId: string | null;
  actorId: string;
};

/**
 * The single write path for a direct payment: insert, rebuild the pair, audit.
 * Callers must run it inside a transaction so the projection and audit commit
 * or roll back with the insert.
 */
async function writeSettlement(tx: Prisma.TransactionClient, input: WriteSettlementInput) {
  const settlement = await tx.settlement.create({
    data: {
      fromUserId: input.fromUserId,
      toUserId: input.toUserId,
      amount: new Prisma.Decimal(input.amountCents).div(100),
      currency: input.currency,
      occurredAt: input.occurredAt,
      note: input.note,
      requestId: input.requestId,
      pinnedSplitId: input.pinnedSplitId,
      groupId: null,
      createdById: input.actorId,
    },
  });

  await rebuildPairAllocations(tx, input.fromUserId, input.toUserId);

  await tx.ledgerEvent.create({
    data: {
      actorId: input.actorId,
      action: 'settlement.created',
      entity: 'Settlement',
      entityId: settlement.id,
      after: settlementSnapshot(settlement),
    },
  });

  return settlement;
}

type WriteGroupSettlementInput = {
  fromUserId: string;
  toUserId: string;
  amountCents: number;
  currency: string;
  occurredAt: Date;
  note: string | null;
  groupId: string;
  actorId: string;
};

/**
 * The write path for a simplified group payment: insert at face value, audit.
 * Group payments are always unpinned with no allocations and never touch the
 * direct pair ledger; the group plan recomputes from the ledger on next read.
 */
async function writeGroupSettlement(
  tx: Prisma.TransactionClient,
  input: WriteGroupSettlementInput,
) {
  const settlement = await tx.settlement.create({
    data: {
      fromUserId: input.fromUserId,
      toUserId: input.toUserId,
      amount: new Prisma.Decimal(input.amountCents).div(100),
      currency: input.currency,
      occurredAt: input.occurredAt,
      note: input.note,
      requestId: null,
      pinnedSplitId: null,
      groupId: input.groupId,
      createdById: input.actorId,
    },
  });

  await tx.ledgerEvent.create({
    data: {
      actorId: input.actorId,
      action: 'settlement.created',
      entity: 'Settlement',
      entityId: settlement.id,
      after: settlementSnapshot(settlement),
    },
  });

  return settlement;
}

/**
 * Records the current simplified transfer between two group members. Any
 * current group member can record it (matching Splitwise's record-a-payment);
 * the amount is always read from the fresh plan inside the locked transaction,
 * never taken from the form.
 */
export async function settleGroupTransfer(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) {
    redirect('/login');
  }

  const groupId = ((formData.get('groupId') as string) || '').trim();
  const debtorId = ((formData.get('debtorId') as string) || '').trim();
  const creditorId = ((formData.get('creditorId') as string) || '').trim();
  const currency = ((formData.get('currency') as string) || '').trim();
  const note = ((formData.get('note') as string) || '').trim() || null;

  if (!groupId) return { error: 'Group not found.' };
  if (!debtorId || !creditorId || !currency) {
    return { error: 'Nothing to settle there.' };
  }

  const prefetchedRates = await prefetchRatesForGroup(groupId, user.id);

  const result = await db.$transaction(
    async (tx) => {
      const locked = await lockGroupForMemberWrite(tx, groupId, user.id);
      if (!locked.ok) return locked;

      const data = await loadGroupLedgerData(tx, groupId);
      if (!data) return { ok: false as const, error: 'Group not found.' };

      const { converted } = resolveGroupConvertedPlanWithRates(data, prefetchedRates);
      if (!converted.ok) {
        return { ok: false as const, error: convertedPlanUnavailableError(converted) };
      }
      if (currency !== data.sharedCurrency) {
        return { ok: false as const, error: 'Settle in the group shared currency.' };
      }

      const row = converted.plan.find(
        (candidate) =>
          candidate.debtorId === debtorId &&
          candidate.creditorId === creditorId &&
          candidate.currency === data.sharedCurrency,
      );
      if (!row || row.amountCents <= 0) {
        return { ok: false as const, error: 'Nothing to settle there.' };
      }
      await writeGroupSettlement(tx, {
        fromUserId: debtorId,
        toUserId: creditorId,
        amountCents: row.amountCents,
        currency: data.sharedCurrency,
        occurredAt: new Date(),
        note,
        groupId,
        actorId: user.id,
      });
      return { ok: true as const };
    },
    { timeout: 20_000 },
  );
  if (!result.ok) return { error: result.error };

  revalidateSettlementPaths([debtorId, creditorId], groupId);
  return { ok: true };
}

/**
 * Records a payment the current user made to someone else.
 *
 * `amountCents` is the validated minor-unit boundary; `Decimal(12,2)` is built
 * exactly once by `writeSettlement`. A repeated `requestId` is a successful
 * no-op, so a double-submitted form cannot create a second payment.
 */
export async function recordSettlement(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) {
    redirect('/login');
  }

  const input = validateSettlementInput(formData, user.id);
  if ('error' in input) {
    return input;
  }

  if (input.requestId) {
    const existing = await db.settlement.findUnique({
      where: { requestId: input.requestId },
      select: { id: true },
    });
    if (existing) {
      return { ok: true };
    }
  }

  const recipient = await db.user.findFirst({
    where: { id: input.toId, deletedAt: null },
    select: { id: true },
  });
  if (!recipient) {
    return { error: 'Person not found.' };
  }

  // The pin targets one split so "mark this expense paid" clears it first; the
  // engine falls back to oldest-first when the pin is no longer eligible.
  if (input.splitId) {
    const split = await db.expenseSplit.findFirst({
      where: {
        id: input.splitId,
        userId: user.id,
        expense: {
          paidById: input.toId,
          currency: input.currency,
          deletedAt: null,
          groupId: null,
        },
      },
      select: { id: true },
    });
    if (!split) {
      return { error: 'Expense not found.' };
    }
  }

  try {
    await db.$transaction(
      async (tx) => {
        await writeSettlement(tx, {
          fromUserId: user.id,
          toUserId: input.toId,
          amountCents: input.amountCents,
          currency: input.currency,
          occurredAt: input.occurredAt,
          note: input.note,
          pinnedSplitId: input.splitId,
          requestId: input.requestId,
          actorId: user.id,
        });
      },
      { timeout: 20_000 },
    );
  } catch (error) {
    // A concurrent retry may have won the `requestId` race. Only treat that as
    // success when the requested settlement really exists: any other unique
    // violation rolled the payment back and must surface as an error.
    if (input.requestId && isUniqueViolation(error)) {
      const existing = await db.settlement.findUnique({
        where: { requestId: input.requestId },
        select: { id: true },
      });
      if (existing) {
        return { ok: true };
      }
    }
    throw error;
  }

  revalidateSettlementPaths([user.id, input.toId], null);
  return { ok: true };
}

/**
 * Edits `amount`, `occurredAt`, and `note`. The parties and currency are fixed
 * for the life of a settlement: attempts to change them are rejected rather
 * than silently ignored.
 */
export async function editSettlement(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) {
    redirect('/login');
  }

  const settlementId = (formData.get('settlementId') as string) || '';
  if (!settlementId) {
    return { error: 'Settlement not found.' };
  }

  const settlement = await db.settlement.findFirst({
    where: {
      id: settlementId,
      deletedAt: null,
      OR: [
        { fromUserId: user.id },
        { toUserId: user.id },
        { groupId: { not: null }, createdById: user.id },
      ],
    },
  });
  if (!settlement) {
    return { error: 'Settlement not found.' };
  }

  const fromUserId = ((formData.get('fromUserId') as string) || '').trim();
  const toUserId = ((formData.get('toUserId') as string) || '').trim();
  const currency = ((formData.get('currency') as string) || '').trim();

  if (fromUserId && fromUserId !== settlement.fromUserId) {
    return { error: "You can't change who paid this settlement." };
  }
  if (toUserId && toUserId !== settlement.toUserId) {
    return { error: "You can't change who received this settlement." };
  }
  if (currency && currency.toUpperCase() !== settlement.currency) {
    return { error: "You can't change the currency of this settlement." };
  }

  const input = validateSettlementEditInput(formData);
  if ('error' in input) {
    return input;
  }

  const amount = new Prisma.Decimal(input.amountCents).div(100);

  const result = await db.$transaction(
    async (tx) => {
      if (settlement.groupId) {
        // Serialize group-ledger edits with settleGroupTransfer/settleAll.
        const locked = await lockGroupForWrite(tx, settlement.groupId);
        if (!locked.ok) return { ok: false as const, error: locked.error };
      }

      const updated = await tx.settlement.update({
        where: { id: settlement.id },
        data: { amount, occurredAt: input.occurredAt, note: input.note },
      });

      if (!settlement.groupId) {
        await rebuildPairAllocations(tx, settlement.fromUserId, settlement.toUserId);
      }

      await tx.ledgerEvent.create({
        data: {
          actorId: user.id,
          action: 'settlement.updated',
          entity: 'Settlement',
          entityId: settlement.id,
          before: settlementSnapshot(settlement),
          after: settlementSnapshot(updated),
        },
      });
      return { ok: true as const };
    },
    { timeout: 20_000 },
  );
  if (!result.ok) return { error: result.error };

  revalidateSettlementPaths(
    [settlement.fromUserId, settlement.toUserId],
    settlement.groupId ?? null,
  );
  return { ok: true };
}

/** Soft-deletes a settlement, which reopens exactly the shares it covered. */
export async function deleteSettlement(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) {
    redirect('/login');
  }

  const settlementId = (formData.get('settlementId') as string) || '';
  if (!settlementId) {
    return { error: 'Settlement not found.' };
  }

  const settlement = await db.settlement.findFirst({
    where: {
      id: settlementId,
      deletedAt: null,
      OR: [
        { fromUserId: user.id },
        { toUserId: user.id },
        { groupId: { not: null }, createdById: user.id },
      ],
    },
  });
  if (!settlement) {
    return { error: 'Settlement not found.' };
  }

  const result = await db.$transaction(
    async (tx) => {
      if (settlement.groupId) {
        // Serialize group-ledger edits with settleGroupTransfer/settleAll.
        const locked = await lockGroupForWrite(tx, settlement.groupId);
        if (!locked.ok) return { ok: false as const, error: locked.error };
      }

      const deleted = await tx.settlement.update({
        where: { id: settlement.id },
        data: { deletedAt: new Date() },
      });

      if (!settlement.groupId) {
        await rebuildPairAllocations(tx, settlement.fromUserId, settlement.toUserId);
      }

      await tx.ledgerEvent.create({
        data: {
          actorId: user.id,
          action: 'settlement.deleted',
          entity: 'Settlement',
          entityId: settlement.id,
          before: settlementSnapshot(settlement),
          after: settlementSnapshot(deleted),
        },
      });
      return { ok: true as const };
    },
    { timeout: 20_000 },
  );
  if (!result.ok) return { error: result.error };

  revalidateSettlementPaths(
    [settlement.fromUserId, settlement.toUserId],
    settlement.groupId ?? null,
  );
  return { ok: true };
}

export async function editExpense(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) {
    redirect('/login');
  }

  const expenseId = formData.get('expenseId') as string;
  const rawAmount = formData.get('amount') as string;
  const note = (formData.get('note') as string)?.trim() || null;
  const payerId = (formData.get('paidById') as string) || user.id;

  const amount = new Prisma.Decimal(rawAmount || '0');
  if (amount.lte(0)) {
    return { error: 'Enter an amount greater than zero.' };
  }
  const totalCents = amount.times(100);

  const occurredAtValue = (formData.get('occurredAt') as string) ?? '';
  const occurredAt = parseExpenseDate(occurredAtValue);
  if (!occurredAt) return { error: 'Choose the date the expense happened.' };
  if (isFutureExpenseDate(occurredAtValue)) {
    return { error: 'The date cannot be in the future.' };
  }

  const expense = await db.expense.findFirst({
    where: {
      id: expenseId,
      deletedAt: null,
      ...expenseManageWhere(user.id),
    },
    include: { splits: { select: { userId: true } } },
  });

  if (!expense) {
    return { error: 'Expense not found.' };
  }

  // The form submits the whole participant set, not just the original splits.
  // Adding and removing people is allowed; the ledger rebuild below reallocates
  // their shares and turns an orphaned payment into credit.
  const participantSet = normalizeParticipantIds(
    formData.getAll('participantIds').filter((value): value is string => typeof value === 'string'),
  );
  if (!participantSet.ok) {
    return { error: participantSet.error };
  }
  const finalParticipantIds = participantSet.ids;

  if (!finalParticipantIds.includes(payerId)) {
    return { error: 'The payer must be part of this expense.' };
  }

  // Same no-solo rule as `createExpense`: a natural payer share is valid, but
  // the payer still needs at least one other participant to owe them.
  if (!finalParticipantIds.some((id) => id !== payerId)) {
    return { error: 'Choose at least one person to split with.' };
  }

  // Read each participant's amount; splits must match the total exactly.
  const splits: { userId: string; amount: Prisma.Decimal }[] = [];
  let splitCents = new Prisma.Decimal(0);

  for (const participantId of finalParticipantIds) {
    const raw = (formData.get(`amount_${participantId}`) as string) || '';
    const cents = new Prisma.Decimal(raw || '0').times(100).round();
    if (cents.lt(0)) {
      return { error: 'Splits cannot be negative.' };
    }
    splits.push({ userId: participantId, amount: cents.dividedBy(100) });
    splitCents = splitCents.plus(cents);
  }

  if (!splitCents.equals(totalCents)) {
    return {
      error: `Splits must add up to ${totalCents.dividedBy(100).toFixed(2)}. They total ${splitCents
        .dividedBy(100)
        .toFixed(2)}.`,
    };
  }

  // One rebuild per pair, same remote-pooled-database budget as `createExpense`.
  const result = await db.$transaction(
    async (tx) => {
      // Serialize with every other edit/delete of this expense. Group expenses
      // use the group row; direct expenses have no group, so lock the expense.
      if (expense.groupId) {
        const locked = await lockGroupForWrite(tx, expense.groupId);
        if (!locked.ok) return locked;
        if (locked.group.archivedAt) {
          return {
            ok: false as const,
            error: 'This group is archived. Unarchive it to edit expenses.',
          };
        }
      } else {
        const locked = await lockExpenseForWrite(tx, expenseId);
        if (!locked.ok) return locked;
      }

      // Re-read the payer and split set after the lock: a concurrent edit may
      // have moved the creditor or dropped a participant since the outer read.
      const current = await tx.expense.findFirst({
        where: {
          id: expenseId,
          deletedAt: null,
          OR: [{ groupId: null }, { group: { deletedAt: null } }],
        },
        select: {
          groupId: true,
          paidById: true,
          splits: { select: { id: true, userId: true } },
        },
      });
      if (!current || !(await canManageExpense(tx, current, user.id))) {
        return { ok: false as const, error: 'Expense not found.' };
      }

      const currentIds = current.splits.map((split) => split.userId);
      const newIds = finalParticipantIds.filter((id) => !currentIds.includes(id));

      // New participants are gated on the fresh shape; existing ones stay
      // eligible even if their contact/group membership has lapsed.
      if (newIds.length > 0) {
        if (expense.groupId) {
          const members = await tx.groupMember.findMany({
            where: { groupId: expense.groupId, userId: { in: newIds } },
            select: { userId: true },
          });
          const allowed = new Set(members.map((member) => member.userId));
          if (ineligibleNewParticipants(finalParticipantIds, currentIds, allowed).length > 0) {
            return {
              ok: false as const,
              error: 'Only group members can be added to this group expense.',
            };
          }
        } else {
          const contactLinks = await tx.contact.findMany({
            where: {
              ownerId: user.id,
              contactId: { in: newIds },
              contact: { deletedAt: null },
            },
            select: { contactId: true },
          });
          const allowed = new Set([user.id, ...contactLinks.map((link) => link.contactId)]);
          if (ineligibleNewParticipants(finalParticipantIds, currentIds, allowed).length > 0) {
            return { ok: false as const, error: 'You can only add people from your contacts.' };
          }
        }
      }

      await tx.expense.update({
        where: { id: expenseId },
        data: { paidById: payerId, amount, note, occurredAt },
      });
      for (const split of splits) {
        await tx.expenseSplit.upsert({
          where: { expenseId_userId: { expenseId, userId: split.userId } },
          create: { expenseId, userId: split.userId, amount: split.amount },
          update: { amount: split.amount },
        });
      }

      // A payer change turns the new payer's old borrower share into a
      // self-share. No pair rebuild matches a self-share, so release its
      // allocations and projection here before rebuilding.
      if (current.paidById !== payerId) {
        await resetPayerSelfSplit(tx, expenseId, payerId);
      }

      // Removed participants: allocations restrict-delete their split, so they
      // go first. The rebuild then releases/reapplies every surviving payment.
      const finalIds = new Set(finalParticipantIds);
      const doomedSplits = current.splits.filter((split) => !finalIds.has(split.userId));
      if (doomedSplits.length > 0) {
        const doomedIds = doomedSplits.map((split) => split.id);
        await tx.settlementAllocation.deleteMany({ where: { splitId: { in: doomedIds } } });
        await tx.expenseSplit.deleteMany({ where: { id: { in: doomedIds } } });
      }

      // Group expenses are pooled in the group ledger; only direct expansions
      // rebuild pairs. Old shapes: the fresh shape after the lock, plus the
      // stale outer read so a pair dropped by a concurrent edit is still
      // rebuilt. The submitted set is the new shape.
      if (!expense.groupId) {
        const pairs = affectedPairsForExpenses([
          expense,
          current,
          {
            groupId: null,
            paidById: payerId,
            splits: finalParticipantIds.map((userId) => ({ userId })),
          },
        ]);

        // The rebuild owns the settled-amount projection: new amounts re-open
        // or re-close each share from the surviving payments.
        for (const [userAId, userBId] of pairs) {
          await rebuildPairAllocations(tx, userAId, userBId);
        }
      }
      return { ok: true as const };
    },
    { timeout: 20_000 },
  );
  if (!result.ok) return { error: result.error };

  revalidatePath('/dashboard');
  revalidatePath('/people');
  if (expense.groupId) {
    revalidatePath(`/people/${expense.groupId}`);
  }

  return { ok: true as const };
}

/** Group name and archive state show up on every ledger surface. */
function revalidateGroupPaths(groupId: string) {
  revalidatePath('/people');
  revalidatePath(`/people/${groupId}`);
  revalidatePath('/dashboard');
  revalidatePath('/expenses');
}

export async function createGroup(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');

  const name = (formData.get('name') as string)?.trim() ?? '';
  const description = (formData.get('description') as string)?.trim() || null;
  const rawSharedCurrency = ((formData.get('sharedCurrency') as string) ?? '').trim();

  if (!name) {
    return { error: 'Enter a group name.' };
  }

  let sharedCurrency: string;
  if (rawSharedCurrency) {
    const valid = validateCurrency(rawSharedCurrency);
    if (!valid) return { error: 'Invalid currency.' };
    sharedCurrency = valid;
  } else {
    const creator = await db.user.findUnique({
      where: { id: user.id },
      select: { currency: true },
    });
    sharedCurrency = validateCurrency(creator?.currency ?? 'HKD') ?? 'HKD';
  }

  const group = await db.group.create({
    data: {
      name,
      description,
      sharedCurrency,
      members: { create: { userId: user.id, role: 'owner' } },
    },
  });

  revalidatePath('/people');
  return { ok: true as const, groupId: group.id };
}

export async function renameGroup(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');

  const groupId = (formData.get('groupId') as string) || '';
  const name = (formData.get('name') as string)?.trim() ?? '';

  if (!name) {
    return { error: 'Enter a group name.' };
  }

  const result = await db.$transaction(
    async (tx) => {
      const locked = await lockGroupForMemberWrite(tx, groupId, user.id);
      if (!locked.ok) return locked;
      if (!canManageGroup(locked.role)) return ownerOnly('rename this group');
      if (locked.group.archivedAt) {
        return { ok: false as const, error: 'Unarchive this group to rename it.' };
      }

      await tx.group.update({ where: { id: groupId }, data: { name } });
      return { ok: true as const };
    },
    { timeout: 20_000 },
  );
  if (!result.ok) return { error: result.error };

  revalidateGroupPaths(groupId);
  return {};
}

// Archive pauses the group workspace: no new expenses or invites. The ledger
// itself stays settleable everywhere — archive must not trap an existing debt.
export async function updateGroupSharedCurrency(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');

  const groupId = (formData.get('groupId') as string) || '';
  const currency = validateCurrency((formData.get('currency') as string) ?? '');
  if (!currency) return { error: 'Invalid currency.' };

  const result = await db.$transaction(
    async (tx) => {
      const locked = await lockGroupForMemberWrite(tx, groupId, user.id);
      if (!locked.ok) return locked;
      if (!canManageGroup(locked.role)) return ownerOnly('change this group currency');
      if (locked.group.archivedAt) {
        return { ok: false as const, error: 'Unarchive this group to change its currency.' };
      }
      const activeGroupPayments = await tx.settlement.count({
        where: { groupId, deletedAt: null },
      });
      if (activeGroupPayments > 0) {
        return {
          ok: false as const,
          error: 'Settle up before changing the shared currency.',
        };
      }

      await tx.group.update({ where: { id: groupId }, data: { sharedCurrency: currency } });
      return { ok: true as const };
    },
    { timeout: 20_000 },
  );
  if (!result.ok) return { error: result.error };

  revalidateGroupPaths(groupId);
  return {};
}

export async function shareGroupPlan(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');

  const groupId = (formData.get('groupId') as string) || '';
  const rawPlanView = ((formData.get('planView') as string) || 'converted').trim();
  if (rawPlanView !== 'converted' && rawPlanView !== 'native') {
    return { error: 'Invalid plan view.' };
  }
  const planView: GroupPlanView = rawPlanView;
  const prefetchedRates = await prefetchRatesForGroup(groupId, user.id);

  const result = await db.$transaction(
    async (tx) => {
      const locked = await lockGroupForMemberWrite(tx, groupId, user.id);
      if (!locked.ok) return locked;

      const ledgerData = await loadGroupLedgerData(tx, groupId);
      if (!ledgerData) return { ok: false as const, error: 'Group not found.' };
      if (ledgerData.snapshotExpenses.length === 0) {
        return { ok: false as const, error: 'Add an expense before sharing this group.' };
      }

      const { converted, rates } = resolveGroupConvertedPlanWithRates(ledgerData, prefetchedRates);
      let plan;
      if (planView === 'converted') {
        if (!converted.ok) {
          return { ok: false as const, error: convertedPlanUnavailableError(converted) };
        }
        plan = converted.plan;
      } else {
        plan = converted.nativePlan;
      }
      const now = new Date();
      const expiresAt = new Date(now.getTime() + 72 * 60 * 60 * 1000);
      const token = createShareToken();
      const snapshot = buildGroupPlanShareSnapshot({
        groupName: ledgerData.name,
        sharedCurrency: ledgerData.sharedCurrency,
        sharedAt: now,
        expiresAt,
        memberIds: ledgerData.memberIds,
        names: ledgerData.names,
        expenses: ledgerData.snapshotExpenses,
        plan,
        rates,
        planView,
      });

      await tx.groupPlanShare.create({
        data: {
          token,
          groupId,
          createdById: user.id,
          snapshot: snapshot as unknown as Prisma.InputJsonValue,
          expiresAt,
          revokedAt: null,
        },
      });
      return { ok: true as const, token, snapshot };
    },
    { timeout: 20_000 },
  );
  if (!result.ok) return { error: result.error };

  revalidateGroupPaths(groupId);
  return { ok: true as const, token: result.token, snapshot: result.snapshot };
}

export async function revokeGroupPlanShare(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');

  const shareId = (formData.get('shareId') as string) || '';
  const groupId = (formData.get('groupId') as string) || '';
  if (!shareId) return { error: 'Share link not found.' };

  const share = await db.groupPlanShare.findFirst({
    where: {
      id: shareId,
      createdById: user.id,
      revokedAt: null,
      expiresAt: { gt: new Date() },
      ...(groupId ? { groupId } : {}),
    },
    select: { id: true, groupId: true },
  });
  if (!share) return { error: 'Share link not found.' };

  await db.groupPlanShare.update({
    where: { id: share.id },
    data: { revokedAt: new Date() },
  });
  revalidateGroupPaths(share.groupId);
  return { ok: true as const };
}

export async function archiveGroup(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');

  const groupId = (formData.get('groupId') as string) || '';
  const result = await db.$transaction(
    async (tx) => {
      const locked = await lockGroupForMemberWrite(tx, groupId, user.id);
      if (!locked.ok) return locked;
      if (!canManageGroup(locked.role)) return ownerOnly('archive this group');

      if (!locked.group.archivedAt) {
        await tx.group.update({ where: { id: groupId }, data: { archivedAt: new Date() } });
      }
      return { ok: true as const };
    },
    { timeout: 20_000 },
  );
  if (!result.ok) return { error: result.error };

  revalidateGroupPaths(groupId);
  return {};
}

export async function unarchiveGroup(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');

  const groupId = (formData.get('groupId') as string) || '';
  const result = await db.$transaction(
    async (tx) => {
      const locked = await lockGroupForMemberWrite(tx, groupId, user.id);
      if (!locked.ok) return locked;
      if (!canManageGroup(locked.role)) return ownerOnly('unarchive this group');

      if (locked.group.archivedAt) {
        await tx.group.update({ where: { id: groupId }, data: { archivedAt: null } });
      }
      return { ok: true as const };
    },
    { timeout: 20_000 },
  );
  if (!result.ok) return { error: result.error };

  revalidateGroupPaths(groupId);
  return {};
}

export async function transferGroupOwnership(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');

  const groupId = (formData.get('groupId') as string) || '';
  const targetUserId = (formData.get('targetUserId') as string) || '';

  if (!targetUserId) return { error: 'Choose a member to make the owner.' };
  if (targetUserId === user.id) {
    return { error: 'You already own this group. Choose another member.' };
  }

  const result = await db.$transaction(
    async (tx) => {
      const locked = await lockGroupForMemberWrite(tx, groupId, user.id);
      if (!locked.ok) return locked;
      if (!canManageGroup(locked.role)) return ownerOnly('transfer ownership');
      if (locked.group.archivedAt) {
        return {
          ok: false as const,
          error: 'Unarchive this group before transferring ownership.',
        };
      }

      const target = await tx.groupMember.findFirst({
        where: { groupId, userId: targetUserId },
        select: { id: true, user: { select: { email: true, deletedAt: true } } },
      });
      if (!target) {
        return { ok: false as const, error: 'That person is not a member of this group.' };
      }
      if (!isAccountBackedMember(target.user)) {
        return {
          ok: false as const,
          error: 'Only a member with an account can own this group.',
        };
      }
      // Both rows move in one transaction: the group must never have zero or
      // two owners between these writes.
      await tx.groupMember.update({ where: { id: target.id }, data: { role: 'owner' } });
      await tx.groupMember.updateMany({
        where: { groupId, userId: user.id },
        data: { role: 'member' },
      });
      return { ok: true as const };
    },
    { timeout: 20_000 },
  );
  if (!result.ok) return { error: result.error };

  revalidateGroupPaths(groupId);
  return {};
}

export async function inviteToGroup(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');

  const groupId = formData.get('groupId') as string;
  const email = ((formData.get('email') as string) ?? '').trim().toLowerCase();

  if (!groupId) return { error: 'Group not found.' };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { error: 'Enter a valid email.' };
  }
  if (email === user.email) {
    return { error: "You can't invite yourself." };
  }

  const result = await db.$transaction(
    async (tx) => {
      const locked = await lockGroupForMemberWrite(tx, groupId, user.id);
      if (!locked.ok) return locked;
      if (!canManageGroup(locked.role)) return ownerOnly('invite people');
      if (locked.group.archivedAt) {
        return {
          ok: false as const,
          error: 'This group is archived. Unarchive it to invite people.',
        };
      }

      const existingMember = await tx.groupMember.findFirst({
        where: { groupId, user: { email, deletedAt: null } },
        select: { id: true },
      });
      if (existingMember) {
        return { ok: false as const, error: 'Already a member of this group.' };
      }

      const existingInvite = await tx.groupInvite.findFirst({
        where: { groupId, email },
        select: { id: true },
      });
      if (existingInvite) {
        return { ok: false as const, error: 'Already invited.' };
      }

      await tx.groupInvite.create({
        data: { groupId, email, inviterId: user.id },
      });
      return { ok: true as const };
    },
    { timeout: 20_000 },
  );
  if (!result.ok) return { error: result.error };

  await resolveInvitesForEmail(email);

  revalidatePath('/people');
  revalidatePath(`/people/${groupId}`);
  return { ok: true as const };
}

/**
 * Add one of the owner's contacts straight into the group. Ghost contacts get
 * a membership only; account-backed contacts also get a joined invite row so
 * the existing "you were added to a group" notice fires for them.
 */
export async function addContactToGroup(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');

  const groupId = (formData.get('groupId') as string) ?? '';
  const contactId = (formData.get('contactId') as string) ?? '';
  if (!groupId) return { error: 'Group not found.' };
  if (!contactId) return { error: 'Contact not found.' };

  let result;
  try {
    result = await db.$transaction(
      async (tx) => {
        const locked = await lockGroupForMemberWrite(tx, groupId, user.id);
        if (!locked.ok) return locked;
        if (!canManageGroup(locked.role)) return ownerOnly('add people');
        if (locked.group.archivedAt) {
          return {
            ok: false as const,
            error: 'This group is archived. Unarchive it to add people.',
          };
        }

        const contact = await tx.contact.findFirst({
          where: { ownerId: user.id, contactId, contact: { deletedAt: null } },
          include: {
            contact: { select: { id: true, email: true, isRegistered: true } },
          },
        });
        if (!contact) {
          return { ok: false as const, error: 'Contact not found.' };
        }

        const existingMember = await tx.groupMember.findFirst({
          where: { groupId, userId: contactId },
          select: { id: true },
        });
        if (existingMember) {
          return { ok: false as const, error: 'Already a member of this group.' };
        }

        await tx.groupMember.create({
          data: { groupId, userId: contactId, role: 'member' },
        });

        const target = contact.contact;
        if (target.isRegistered && target.email) {
          const email = target.email.trim().toLowerCase();
          const invite = await tx.groupInvite.findFirst({
            where: { groupId, email },
            select: { id: true, status: true },
          });
          if (!invite) {
            await tx.groupInvite.create({
              data: {
                groupId,
                email,
                inviterId: user.id,
                status: 'joined',
                resolvedAt: new Date(),
              },
            });
          } else if (invite.status === 'pending') {
            await tx.groupInvite.update({
              where: { id: invite.id },
              data: { status: 'joined', resolvedAt: new Date() },
            });
          }
        }

        return { ok: true as const };
      },
      { timeout: 20_000 },
    );
  } catch (error) {
    console.error('addContactToGroup failed', error);
    return { error: 'Could not add that person just now. Try again.' };
  }
  if (!result.ok) return { error: result.error };

  revalidateGroupPaths(groupId);
  return { ok: true as const };
}

export async function cancelInvite(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');

  const groupId = formData.get('groupId') as string;
  const inviteId = formData.get('inviteId') as string;

  if (!groupId || !inviteId) return { error: 'Invite not found.' };

  const result = await db.$transaction(
    async (tx) => {
      const locked = await lockGroupForMemberWrite(tx, groupId, user.id);
      if (!locked.ok) return locked;
      if (!canManageGroup(locked.role)) return ownerOnly('cancel invites');
      if (locked.group.archivedAt) {
        return {
          ok: false as const,
          error: 'This group is archived. Unarchive it to cancel invites.',
        };
      }

      const deleted = await tx.groupInvite.deleteMany({
        where: { id: inviteId, groupId, status: 'pending' },
      });
      if (deleted.count === 0) {
        return { ok: false as const, error: 'Invite not found.' };
      }
      return { ok: true as const };
    },
    { timeout: 20_000 },
  );
  if (!result.ok) return { error: result.error };

  revalidatePath(`/people/${groupId}`);
}

export async function dismissGroupNotices(_prev: unknown, _formData: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  if (!user.email) return {};

  await db.groupInvite.updateMany({
    where: { email: user.email, status: 'joined', noticeSeenAt: null },
    data: { noticeSeenAt: new Date() },
  });

  revalidatePath('/dashboard');
  return {};
}

export async function dismissFriendNotices(_prevState: unknown, _formData: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');

  await db.notice.updateMany({
    where: { userId: user.id, type: 'friend_joined', readAt: null },
    data: { readAt: new Date() },
  });

  revalidatePath('/dashboard');
  return {};
}

export async function sendReminder(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) {
    redirect('/login');
  }

  const toId = (formData.get('toId') as string) || '';
  if (!toId) {
    return { error: 'Missing recipient.' };
  }
  if (toId === user.id) {
    return { error: "You can't remind yourself." };
  }

  const recipient = await db.user.findFirst({
    where: { id: toId, deletedAt: null, isRegistered: true },
    select: { id: true },
  });
  if (!recipient) {
    return { error: 'User not found.' };
  }

  const pair = (await getPairBalances(user.id)).find((p) => p.counterparty.id === toId);
  if (!pair || pair.amountOwedToMe.isZero()) {
    return { error: "There's nothing to settle with this person." };
  }

  await db.reminder.create({ data: { fromId: user.id, toId } });
  revalidatePath('/people');
  return {};
}

// Revalidates both the list page and the dynamic person pages (pattern match revalidates all).
async function revalidatePeople() {
  revalidatePath('/people');
  revalidatePath('/people/[id]', 'page');
}

export async function markRemindersRead(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) {
    redirect('/login');
  }

  const fromId = (formData.get('fromId') as string) || null;

  await db.reminder.updateMany({
    where: {
      toId: user.id,
      readAt: null,
      ...(fromId ? { fromId } : {}),
    },
    data: { readAt: new Date() },
  });

  await revalidatePeople();
  return {};
}

export async function updateContactPhone(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) {
    redirect('/login');
  }

  const userId = (formData.get('userId') as string) || '';
  const phone = ((formData.get('phone') as string) || '').trim();
  if (!userId) {
    return { error: 'Missing user.' };
  }
  if (!phone.startsWith('+')) {
    return { error: 'Enter a valid phone number.' };
  }

  const contact = await db.user.findFirst({ where: { id: userId, deletedAt: null } });
  if (!contact) {
    return { error: 'User not found.' };
  }

  const hasPair = (await getPairBalances(user.id)).some((p) => p.counterparty.id === userId);
  if (!hasPair) {
    return { error: "You don't have any balances with this person." };
  }

  await db.user.update({ where: { id: userId }, data: { phone } });
  await revalidatePeople();
  return {};
}

export async function updateCurrency(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');

  const currency = formData.get('currency') as string;
  if (!currency || !validateCurrency(currency)) {
    return { error: 'Invalid currency.' };
  }

  await db.user.update({ where: { id: user.id }, data: { currency } });
  revalidatePath('/settings');
  revalidatePath('/dashboard');
  revalidatePath('/people');
  return { success: true };
}

export async function updatePaymentDetails(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');

  const parsed = parsePaymentDetails(
    (formData.get('fpsId') as string) ?? '',
    (formData.get('paymeLink') as string) ?? '',
  );
  if ('error' in parsed) {
    return { error: parsed.error };
  }

  await db.user.update({
    where: { id: user.id },
    data: { fpsId: parsed.value.fpsId, paymeLink: parsed.value.paymeLink },
  });

  revalidatePath('/settings');
  revalidatePath('/people');
  revalidatePath('/expenses');
  return { success: true };
}

export async function updateProfile(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');

  const name = ((formData.get('name') as string) ?? '').trim();
  const countryCode = formData.get('countryCode') as string;
  const phoneRaw = formData.get('phone') as string;

  if (!name) {
    return { error: 'Name is required.' };
  }

  const phoneResult = validatePhone(countryCode, phoneRaw);
  if ('error' in phoneResult) {
    return { error: phoneResult.error };
  }

  await db.user.update({
    where: { id: user.id },
    data: { name, phone: phoneResult.fullPhone },
  });

  revalidatePath('/settings');
  revalidatePath('/dashboard');
  return { success: true };
}

export async function updateEmail(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');

  const email = ((formData.get('email') as string) ?? '').trim().toLowerCase();
  const currentPassword = formData.get('currentPassword') as string;

  if (!email) {
    return { error: 'Email is required.' };
  }
  if (!EMAIL_RE.test(email)) {
    return { error: 'Please enter a valid email address.' };
  }
  if (!currentPassword) {
    return { error: 'Enter your current password to confirm.' };
  }

  // Verify current password by attempting sign-in
  const cookieStore = await cookies();
  const supabase = createServerClient(cookieStore);
  const { error: signInError } = await supabase.auth.signInWithPassword({
    email: user.email!,
    password: currentPassword,
  });
  if (signInError) {
    return { error: 'Incorrect password.' };
  }

  // Update email in Supabase Auth (sends confirmation link)
  const { error: updateError } = await supabase.auth.updateUser({ email });
  if (updateError) {
    return { error: updateError.message };
  }

  // TODO: DB update races with Supabase confirmation flow — if user never confirms,
  // Supabase Auth keeps the old email while our DB has the new one. Acceptable for
  // MVP; revisit with a confirmation callback route before launch.
  // Update email in our DB
  await db.user.update({
    where: { id: user.id },
    data: { email },
  });

  revalidatePath('/settings');
  return { success: true };
}

export async function updatePassword(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');

  const currentPassword = formData.get('currentPassword') as string;
  const newPassword = formData.get('newPassword') as string;

  if (!currentPassword) {
    return { error: 'Enter your current password.' };
  }
  if (!newPassword || newPassword.length < 6) {
    return { error: 'New password must be at least 6 characters.' };
  }
  if (currentPassword === newPassword) {
    return { error: 'New password must be different from current password.' };
  }

  // Verify current password
  const cookieStore = await cookies();
  const supabase = createServerClient(cookieStore);
  const { error: signInError } = await supabase.auth.signInWithPassword({
    email: user.email!,
    password: currentPassword,
  });
  if (signInError) {
    return { error: 'Incorrect password.' };
  }

  // Update password
  const { error: updateError } = await supabase.auth.updateUser({ password: newPassword });
  if (updateError) {
    return { error: updateError.message };
  }

  return { success: true };
}

const ALLOWED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5MB
const MAX_IMAGES = 3;

export async function submitFeedback(_prev: unknown, formData: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');

  const type = formData.get('type') as string;
  const message = (formData.get('message') as string)?.trim();
  const email = (formData.get('email') as string)?.trim() || null;

  if (!type || !['bug', 'feature', 'feedback'].includes(type)) {
    return { error: 'Please select a feedback type.' };
  }
  if (!message) {
    return { error: 'Please enter a message.' };
  }

  const imageFiles: File[] = [];
  for (let i = 0; i < MAX_IMAGES; i++) {
    const file = formData.get(`image_${i}`) as File | null;
    if (file && file.size > 0) {
      if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
        return { error: `Invalid file type: ${file.name}. Only PNG, JPG, and WebP are allowed.` };
      }
      if (file.size > MAX_FILE_SIZE) {
        return { error: `${file.name} exceeds 5MB limit.` };
      }
      imageFiles.push(file);
    }
  }

  const cookieStore = await cookies();
  const supabase = createServerClient(cookieStore);

  const imageUrls: string[] = [];
  for (const file of imageFiles) {
    const ext = file.name.split('.').pop() ?? 'png';
    const path = `${user.id}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    const buffer = Buffer.from(await file.arrayBuffer());
    const { error: uploadError } = await supabase.storage
      .from('feedback-images')
      .upload(path, buffer, { contentType: file.type });
    if (uploadError) {
      return { error: `Failed to upload ${file.name}: ${uploadError.message}` };
    }
    const { data: urlData } = supabase.storage.from('feedback-images').getPublicUrl(path);
    imageUrls.push(urlData.publicUrl);
  }

  await db.feedback.create({
    data: {
      userId: user.id,
      type,
      message,
      email,
      images: imageUrls,
    },
  });

  return { success: true };
}

export async function claimGhost(
  _prevState: unknown,
  formData: FormData,
): Promise<{ error?: string }> {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  const claimId = formData.get('claimId');
  if (typeof claimId !== 'string' || !claimId) return { error: 'Claim not found.' };

  const claim = await db.userClaim.findFirst({
    where: { id: claimId, userId: user.id, status: 'pending' },
    select: { id: true, ghostId: true },
  });
  if (!claim) return { error: 'Claim not found.' };

  const me = await db.user.findUnique({
    where: { id: user.id },
    select: { name: true },
  });

  const result = await db.$transaction(
    async (tx): Promise<{ error?: string }> => {
      const adders = await tx.contact.findMany({
        where: { contactId: claim.ghostId },
        select: { ownerId: true },
      });

      // Lock the candidate expenses first, then plan the projection resets
      // against the locked rows. A clean non-zero self-share needs no reset and
      // never blocks the claim; only settled money on the surviving self-share is
      // normalized, preserving its amount.
      const normalizations = await lockAndPlanClaimSelfShareNormalizations(
        tx,
        claim.ghostId,
        user.id,
      );

      await tx.userClaim.update({
        where: { id: claim.id },
        data: { status: 'claimed', resolvedAt: new Date() },
      });
      await mergeGhostIntoUser(tx, claim.ghostId, user.id, normalizations);
      if (adders.length > 0) {
        await tx.notice.createMany({
          data: adders.map((adder) => ({
            userId: adder.ownerId,
            type: 'friend_joined',
            friendName: me?.name ?? 'Someone',
            friendId: user.id,
          })),
        });
      }

      return {};
    },
    { timeout: 20_000 },
  );

  if (result.error) return result;

  revalidatePath('/auth/claim');
  revalidatePath('/dashboard');
  return {};
}

export async function declineGhost(
  _prevState: unknown,
  formData: FormData,
): Promise<{ error?: string }> {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  const claimId = formData.get('claimId');
  if (typeof claimId !== 'string' || !claimId) return { error: 'Claim not found.' };

  const result = await db.userClaim.updateMany({
    where: { id: claimId, userId: user.id, status: 'pending' },
    data: { status: 'declined', resolvedAt: new Date() },
  });
  if (result.count === 0) return { error: 'Claim not found.' };

  revalidatePath('/auth/claim');
  return {};
}
