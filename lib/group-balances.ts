import { Prisma } from '@/lib/generated/prisma/client';

import { convertCentsToTarget, type GroupCurrencyRate } from './group-currency';
import { toCents } from './settlements';

export type GroupExpenseRow = {
  amount: Prisma.Decimal;
  currency: string;
  rate: string | null;
  rateToCurrency: string | null;
  createdAt: Date;
};

export type GroupBalancesUnavailableReason = 'missing-rates' | 'non-shared-payments';

export type GroupBalances = {
  total: Prisma.Decimal;
  owedToViewer: Prisma.Decimal;
  viewerOwes: Prisma.Decimal;
  memberNets: Map<string, Prisma.Decimal>;
  /** Currencies with no usable rate into the group shared currency. */
  unconvertedCurrencies: string[];
  /** Why member nets are unavailable; null when derived from the converted plan. */
  unavailableReason: GroupBalancesUnavailableReason | null;
};

function convertCentsToShared(
  cents: number,
  currency: string,
  sharedCurrency: string,
  rates: ReadonlyMap<string, GroupCurrencyRate | null>,
): number | null {
  return convertCentsToTarget(cents, currency, sharedCurrency, rates.get(currency));
}

/**
 * Summarises a group for display: total of active group expenses and each
 * member's position from the canonical converted plan in the group shared
 * currency (positive = is owed by the group, negative = owes the group).
 * When the converted plan is unavailable (`convertedPositions` is null) member
 * nets stay empty instead of silently reinterpreting legacy ledger positions.
 * Currencies without a usable rate are skipped and reported, never faked 1:1.
 */
export function summarizeGroupBalances(
  expenses: readonly GroupExpenseRow[],
  viewerId: string,
  sharedCurrency: string,
  rates: ReadonlyMap<string, GroupCurrencyRate | null>,
  convertedPositions: ReadonlyMap<string, number> | null,
  unavailableReason: GroupBalancesUnavailableReason | null,
): GroupBalances {
  const unconverted = new Set<string>();
  let total = new Prisma.Decimal(0);
  for (const expense of expenses) {
    const converted = convertCentsToShared(
      toCents(expense.amount),
      expense.currency,
      sharedCurrency,
      rates,
    );
    if (converted === null) {
      unconverted.add(expense.currency);
      continue;
    }
    total = total.add(new Prisma.Decimal(converted).div(100));
  }

  const memberNets = new Map<string, Prisma.Decimal>();
  let owedToViewer = new Prisma.Decimal(0);
  let viewerOwes = new Prisma.Decimal(0);

  if (convertedPositions) {
    for (const [userId, cents] of convertedPositions) {
      if (cents === 0) continue;
      const amount = new Prisma.Decimal(cents).div(100);
      memberNets.set(userId, amount);
      if (userId === viewerId) {
        if (cents > 0) owedToViewer = amount;
        else viewerOwes = amount.abs();
      }
    }
  }

  return {
    total,
    owedToViewer,
    viewerOwes,
    memberNets,
    unconvertedCurrencies: [...unconverted].sort(),
    unavailableReason,
  };
}
