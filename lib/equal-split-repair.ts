/**
 * One-time repair planner for expenses created by the old equal-split rounding
 * rule, which piled every leftover cent onto the last participant.
 *
 * Pure and testable without a database. Integer minor units throughout; the
 * script converts `Decimal` at the edge.
 */

export type EqualSplitRow = {
  id: string;
  userId: string;
  amountCents: number;
};

export type EqualSplitRepair = {
  changes: {
    splitId: string;
    userId: string;
    fromCents: number;
    toCents: number;
  }[];
};

/**
 * Returns the cent changes needed to make one expense match the current rule
 * (one extra cent per person starting with the payer), or null when it is not
 * shaped like an old equal split or already matches.
 *
 * `participantOrder` supplies the non-payer order (the group's join order for
 * group expenses); any split user missing from it is ordered by split id so the
 * result is deterministic.
 */
export function planEqualSplitRepair(input: {
  paidById: string;
  amountCents: number;
  splits: EqualSplitRow[];
  participantOrder?: readonly string[];
}): EqualSplitRepair | null {
  const { paidById, amountCents, splits, participantOrder = [] } = input;
  if (splits.length < 2) return null;
  if (!splits.some((split) => split.userId === paidById)) return null;

  const total = splits.reduce((sum, split) => sum + split.amountCents, 0);
  if (total !== amountCents) return null;

  const base = Math.floor(amountCents / splits.length);
  const remainder = amountCents - base * splits.length;
  if (remainder === 0) return null;

  // Old equal splits: everyone got `base`, one person got all `remainder`.
  const nonBase = splits.filter((split) => split.amountCents !== base);
  if (nonBase.length !== 1 || nonBase[0]!.amountCents !== base + remainder) return null;

  const payer = splits.find((split) => split.userId === paidById)!;
  const ordered: EqualSplitRow[] = [payer];
  const placed = new Set([payer.id]);

  for (const userId of participantOrder) {
    if (userId === paidById) continue;
    const split = splits.find((row) => row.userId === userId);
    if (!split || placed.has(split.id)) continue;
    ordered.push(split);
    placed.add(split.id);
  }

  for (const split of [...splits].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    if (placed.has(split.id)) continue;
    ordered.push(split);
    placed.add(split.id);
  }

  const changes: EqualSplitRepair['changes'] = [];
  ordered.forEach((split, index) => {
    const toCents = base + (index < remainder ? 1 : 0);
    if (split.amountCents === toCents) return;
    changes.push({
      splitId: split.id,
      userId: split.userId,
      fromCents: split.amountCents,
      toCents,
    });
  });

  return changes.length > 0 ? { changes } : null;
}
