import { Prisma } from '@/lib/generated/prisma/client';

import { toViewerCurrency } from './currency-convert';
import type { GroupLedger } from './group-ledger';

export type GroupExpenseRow = {
  amount: Prisma.Decimal;
  currency: string;
  rate: string | null;
  rateToCurrency?: string | null;
};

export type GroupBalances = {
  total: Prisma.Decimal;
  owedToViewer: Prisma.Decimal;
  viewerOwes: Prisma.Decimal;
  memberNets: Map<string, Prisma.Decimal>;
};

/**
 * Summarises a group ledger for display: total of active group expenses and
 * each member's full position converted to the viewer's home currency
 * (positive = is owed by the group, negative = owes the group).
 */
export function summarizeGroupBalances(
  ledger: GroupLedger,
  expenses: readonly GroupExpenseRow[],
  viewerId: string,
  viewerCurrency: string,
): GroupBalances {
  let total = new Prisma.Decimal(0);
  for (const expense of expenses) {
    total = total.add(
      toViewerCurrency(expense.amount, expense.currency, expense.rate, viewerCurrency),
    );
  }

  const memberNets = new Map<string, Prisma.Decimal>();
  let owedToViewer = new Prisma.Decimal(0);
  let viewerOwes = new Prisma.Decimal(0);

  for (const [currency, positions] of ledger.positions) {
    const rate = ledger.rates.get(currency) ?? null;
    for (const [userId, cents] of positions) {
      if (cents === 0) continue;
      const amount = new Prisma.Decimal(cents).div(100);
      const converted = toViewerCurrency(amount, currency, rate, viewerCurrency);
      memberNets.set(userId, (memberNets.get(userId) ?? new Prisma.Decimal(0)).add(converted));
      if (userId === viewerId) {
        if (cents > 0) owedToViewer = owedToViewer.add(converted);
        else viewerOwes = viewerOwes.add(converted.abs());
      }
    }
  }

  return { total, owedToViewer, viewerOwes, memberNets };
}
