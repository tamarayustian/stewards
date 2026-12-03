import type { Prisma } from '@/lib/generated/prisma/client';

import { debtOutstandingCents } from './outstanding';
import { groupSettleAllTargets, type SettleTarget } from './settlement-targets';

/**
 * The group settlement plan is a read-only view of the group's open shares,
 * collapsed the same way `settleAll` collapses a viewer's debts: one row per
 * debtor, creditor and currency. `groupSettleAllTargets` already does the
 * creditor/currency fold, so it runs once per debtor and the debtor identity is
 * carried alongside.
 *
 * Amounts stay in the expense currency — a transfer happens in one currency, and
 * converting here would hide which wallet the money leaves.
 */

export type GroupPlanExpense = {
  paidById: string;
  currency: string;
  occurredAt: Date | null;
  createdAt: Date;
  splits: {
    id: string;
    userId: string;
    amount: Prisma.Decimal | string;
    settledAmount: Prisma.Decimal | string;
  }[];
};

export type GroupSettlementPlanRow = {
  debtorId: string;
  debtorName: string;
  creditorId: string;
  creditorName: string;
  currency: string;
  amountCents: number;
};

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function buildGroupSettlementPlan(
  expenses: GroupPlanExpense[],
  names: ReadonlyMap<string, string>,
): GroupSettlementPlanRow[] {
  const targetsByDebtor = new Map<string, SettleTarget[]>();

  for (const expense of expenses) {
    for (const split of expense.splits) {
      // A payer's own share carries no debt, whatever its amount.
      const amountCents = debtOutstandingCents({
        splitUserId: split.userId,
        payerId: expense.paidById,
        amount: split.amount,
        settledAmount: split.settledAmount,
      });
      if (amountCents <= 0) continue;

      const targets = targetsByDebtor.get(split.userId) ?? [];
      targets.push({
        creditorId: expense.paidById,
        currency: expense.currency,
        splitId: split.id,
        amountCents,
        // The expense date is the ledger date; legacy rows fall back to creation.
        occurredAt: expense.occurredAt ?? expense.createdAt,
        createdAt: expense.createdAt,
      });
      targetsByDebtor.set(split.userId, targets);
    }
  }

  const nameOf = (id: string) => names.get(id) ?? 'Unknown member';
  const plan: GroupSettlementPlanRow[] = [];

  for (const [debtorId, targets] of targetsByDebtor) {
    for (const target of groupSettleAllTargets(targets)) {
      plan.push({
        debtorId,
        debtorName: nameOf(debtorId),
        creditorId: target.creditorId,
        creditorName: nameOf(target.creditorId),
        currency: target.currency,
        amountCents: target.amountCents,
      });
    }
  }

  // People read the plan by name, not by UUID; ids break ties deterministically.
  return plan.sort(
    (a, b) =>
      compareText(a.debtorName, b.debtorName) ||
      compareText(a.creditorName, b.creditorName) ||
      compareText(a.currency, b.currency) ||
      compareText(a.debtorId, b.debtorId) ||
      compareText(a.creditorId, b.creditorId),
  );
}
