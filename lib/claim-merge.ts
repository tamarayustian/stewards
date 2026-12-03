import { toCents } from '@/lib/settlements';

/** Money exactly as Prisma returns it (`Decimal`) or as a test passes it. */
export type ClaimMergeMoney = string | number | { toString(): string };

export type ClaimMergeSplitLike = {
  id: string;
  userId: string;
  amount: ClaimMergeMoney;
  settledAmount?: ClaimMergeMoney | null;
  settledAt?: Date | null;
  allocations?: readonly { amount: ClaimMergeMoney }[] | null;
};

export type ClaimMergeExpenseLike = {
  id: string;
  note: string | null;
  amount: ClaimMergeMoney;
  currency: string;
  paidById: string;
  splits: readonly ClaimMergeSplitLike[];
};

/** One expense that cannot change hands without leaving a payer self-share. */
export type ClaimMergeConflict = {
  expenseId: string;
  note: string | null;
  amount: ClaimMergeMoney;
  currency: string;
  /** Who pays the expense before the merge. */
  payerRole: 'ghost' | 'target';
  splitId: string;
  splitUserId: string;
  splitAmount: ClaimMergeMoney;
  splitSettledAmount: ClaimMergeMoney;
  /** Active allocations on the split, in minor units. */
  allocationCents: number;
};

function allocationCents(split: ClaimMergeSplitLike): number {
  return (split.allocations ?? []).reduce(
    (total, allocation) => total + toCents(String(allocation.amount)),
    0,
  );
}

/**
 * Whether a split carries money that cannot be parked on its own payer.
 *
 * The amount and the settled projection both count; an allocation is also
 * evidence of cleared money even if a stale projection says otherwise.
 */
function splitCarriesMoney(split: ClaimMergeSplitLike): boolean {
  return (
    toCents(String(split.amount)) !== 0 ||
    toCents(String(split.settledAmount ?? 0)) !== 0 ||
    allocationCents(split) !== 0
  );
}

function toConflict(
  expense: ClaimMergeExpenseLike,
  split: ClaimMergeSplitLike,
  payerRole: ClaimMergeConflict['payerRole'],
): ClaimMergeConflict {
  return {
    expenseId: expense.id,
    note: expense.note,
    amount: expense.amount,
    currency: expense.currency,
    payerRole,
    splitId: split.id,
    splitUserId: split.userId,
    splitAmount: split.amount,
    splitSettledAmount: split.settledAmount ?? 0,
    allocationCents: allocationCents(split),
  };
}

/**
 * Expenses where merging the ghost into the target would leave the target
 * holding a non-zero or settled share of their own expense.
 *
 * The two shapes are symmetric: the ghost pays and the target already holds a
 * share, or the target pays and the ghost holds the share that is about to
 * move. A 0.00/0.00 self-share is harmless and stays mergeable. Pair rebuilds
 * ignore payer self-shares, so letting either shape through would strand the
 * split's settled projection and allocations.
 */
export function findClaimMergeConflicts(input: {
  ghostId: string;
  targetUserId: string;
  expenses: readonly ClaimMergeExpenseLike[];
}): ClaimMergeConflict[] {
  const conflicts: ClaimMergeConflict[] = [];

  for (const expense of input.expenses) {
    if (expense.paidById === input.ghostId) {
      const targetSplit = expense.splits.find((split) => split.userId === input.targetUserId);
      if (targetSplit && splitCarriesMoney(targetSplit)) {
        conflicts.push(toConflict(expense, targetSplit, 'ghost'));
      }
    } else if (expense.paidById === input.targetUserId) {
      const ghostSplit = expense.splits.find((split) => split.userId === input.ghostId);
      if (ghostSplit && splitCarriesMoney(ghostSplit)) {
        conflicts.push(toConflict(expense, ghostSplit, 'target'));
      }
    }
  }

  return conflicts;
}

/** One expense whose surviving payer self-share must have its projection reset. */
export type ClaimSelfShareNormalization = { expenseId: string };

/**
 * Whether a split that is about to become a payer self-share carries cleared
 * money. Only the settled projection and any allocation count: a clean non-zero
 * amount is a valid natural share and must survive the merge untouched. An
 * allocation is evidence of an applied payment even when its amount is zero or
 * the rows offset, so presence alone matters.
 */
function selfShareNeedsNormalization(split: ClaimMergeSplitLike): boolean {
  return (
    toCents(String(split.settledAmount ?? 0)) !== 0 ||
    split.settledAt != null ||
    (split.allocations?.length ?? 0) > 0
  );
}

/** The splits on a candidate expense that belong to the ghost or the target. */
function selfShareSplits(
  expense: ClaimMergeExpenseLike,
  ghostId: string,
  targetUserId: string,
): readonly ClaimMergeSplitLike[] {
  return expense.splits.filter(
    (split) => split.userId === ghostId || split.userId === targetUserId,
  );
}

/**
 * Expenses whose merge-created payer self-share still holds settled money.
 *
 * Both contributing splits are inspected because a merge sums them: when the
 * ghost pays, the ghost's share and the target's share both end up on the
 * target's self-share; when the target pays, the ghost's share merges into the
 * target's existing own row. A ghost-paid expense can become a self-share even
 * when the ghost is its only participant, while a target-paid expense only
 * matters when the ghost's share is about to merge.
 *
 * The amount is deliberately not consulted: a clean non-zero self-share is
 * valid natural data, so only its projection needs normalizing. Each expense is
 * reported once, in input order, because the reset is per expense.
 */
export function findClaimSelfShareNormalizations(input: {
  ghostId: string;
  targetUserId: string;
  expenses: readonly ClaimMergeExpenseLike[];
}): ClaimSelfShareNormalization[] {
  const seen = new Set<string>();
  const normalizations: ClaimSelfShareNormalization[] = [];

  for (const expense of input.expenses) {
    if (seen.has(expense.id)) continue;

    const ghostPays = expense.paidById === input.ghostId;
    if (!ghostPays && expense.paidById !== input.targetUserId) continue;

    const splits = selfShareSplits(expense, input.ghostId, input.targetUserId);
    if (!ghostPays && !splits.some((split) => split.userId === input.ghostId)) continue;
    if (!splits.some(selfShareNeedsNormalization)) continue;

    seen.add(expense.id);
    normalizations.push({ expenseId: expense.id });
  }

  return normalizations;
}

/** User-facing refusal for the first conflicting expense, in claim-page copy. */
export function claimMergeConflictMessage(conflicts: readonly ClaimMergeConflict[]): string {
  const first = conflicts[0];
  if (!first) return '';

  const note = first.note?.trim();
  const label = note ? `the expense "${note}"` : `an expense of ${first.amount} ${first.currency}`;
  const more =
    conflicts.length > 1
      ? ` (and ${conflicts.length - 1} other ${conflicts.length === 2 ? 'expense' : 'expenses'})`
      : '';

  return `Cannot merge this claim yet: ${label}${more} would leave you paying a share to yourself. Ask whoever added it to edit the expense first — change the payer or remove the duplicate participant.`;
}
