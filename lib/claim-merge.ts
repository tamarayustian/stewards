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
