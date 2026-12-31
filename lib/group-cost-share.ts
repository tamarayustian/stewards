import { convertCentsToTarget, type GroupCurrencyRate } from './group-currency';
import type { GroupPlanShareSnapshot } from './group-plan-share';

/**
 * Personal cost share per group member: the sum of every split amount that
 * belongs to the member (including the payer's self-share), converted to the
 * group shared currency. Missing rates stay unconverted so callers never see a
 * fabricated 1:1 amount.
 */

export type GroupCostShareExpense = {
  currency: string;
  splits: readonly { memberId: string; amountCents: number }[];
};

export type MemberCostShare = {
  memberId: string;
  sharedCents: number;
  nativeCents: Map<string, number>;
  unconvertedCurrencies: string[];
};

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function computeMemberCostShares(input: {
  expenses: readonly GroupCostShareExpense[];
  memberIds: readonly string[];
  sharedCurrency: string;
  rates: ReadonlyMap<string, GroupCurrencyRate | null>;
}): Map<string, MemberCostShare> {
  const nativeByMember = new Map<string, Map<string, number>>();
  for (const memberId of input.memberIds) {
    if (!nativeByMember.has(memberId)) nativeByMember.set(memberId, new Map());
  }

  for (const expense of input.expenses) {
    for (const split of expense.splits) {
      const native = nativeByMember.get(split.memberId);
      if (!native) continue;
      native.set(expense.currency, (native.get(expense.currency) ?? 0) + split.amountCents);
    }
  }

  const shares = new Map<string, MemberCostShare>();
  for (const [memberId, nativeCents] of nativeByMember) {
    let sharedCents = 0;
    const unconvertedCurrencies: string[] = [];
    for (const [currency, cents] of nativeCents) {
      if (cents === 0) continue;
      const converted = convertCentsToTarget(
        cents,
        currency,
        input.sharedCurrency,
        input.rates.get(currency),
      );
      if (converted === null) unconvertedCurrencies.push(currency);
      else sharedCents += converted;
    }
    unconvertedCurrencies.sort(compareText);
    shares.set(memberId, { memberId, sharedCents, nativeCents, unconvertedCurrencies });
  }

  return shares;
}

/**
 * Derive member cost shares from an existing frozen plan snapshot, using the
 * snapshot's disambiguated display names as member identifiers.
 */
export function computeSnapshotMemberCostShares(
  snapshot: GroupPlanShareSnapshot,
): Map<string, MemberCostShare> {
  return computeMemberCostShares({
    expenses: snapshot.expenses.map((expense) => ({
      currency: expense.currency,
      splits: expense.splits.map((split) => ({
        memberId: split.name,
        amountCents: split.amountCents,
      })),
    })),
    memberIds: snapshot.members.map((member) => member.name),
    sharedCurrency: snapshot.sharedCurrency,
    rates: new Map(Object.entries(snapshot.rates)),
  });
}
