import type { Prisma } from '@/lib/generated/prisma/client';

import { toCents } from './settlements';

/**
 * Always-on group simplification, per currency.
 *
 * Expense shares stay as recorded: only who pays whom at the end is simplified.
 * Positions are integer minor units (cents); positive means the member is owed
 * money and negative means they owe money. A group payment reduces both sides
 * of the transfer it records, so a square group has no nonzero positions.
 *
 * Client-safe by construction: no runtime Prisma import, and the only shared
 * helper (`toCents`) is itself client-safe.
 */

export type GroupLedgerExpense = {
  paidById: string;
  currency: string;
  createdAt: Date;
  splits: readonly {
    userId: string;
    amount: Prisma.Decimal | string;
    /** Direct-expense projection only; ignored for group balances. */
    settledAmount?: Prisma.Decimal | string;
  }[];
};

export type GroupLedgerPayment = {
  fromUserId: string;
  toUserId: string;
  currency: string;
  amount: Prisma.Decimal | string;
};

export type GroupSettlementPlanRow = {
  debtorId: string;
  debtorName: string;
  creditorId: string;
  creditorName: string;
  currency: string;
  amountCents: number;
};

export type GroupLedger = {
  /** currency -> userId -> net cents; zero positions are omitted. */
  positions: Map<string, Map<string, number>>;
  plan: GroupSettlementPlanRow[];
};

export type GroupLedgerInput = {
  expenses: readonly GroupLedgerExpense[];
  payments?: readonly GroupLedgerPayment[];
  names: ReadonlyMap<string, string>;
};

const UNKNOWN_MEMBER = 'Unknown member';

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function addGroupPosition(
  byCurrency: Map<string, Map<string, number>>,
  currency: string,
  userId: string,
  deltaCents: number,
): void {
  if (deltaCents === 0) return;
  let positions = byCurrency.get(currency);
  if (!positions) {
    positions = new Map();
    byCurrency.set(currency, positions);
  }
  positions.set(userId, (positions.get(userId) ?? 0) + deltaCents);
}

type Balance = { id: string; name: string; cents: number };

const compareBalances = (a: Balance, b: Balance): number =>
  b.cents - a.cents || compareText(a.name, b.name) || compareText(a.id, b.id);

export function simplifyGroupPositions(
  rawPositions: Map<string, Map<string, number>>,
  names: ReadonlyMap<string, string>,
): GroupLedger {
  const orderedCurrencies = [...rawPositions.keys()].sort(compareText);
  const nameOf = (id: string) => names.get(id) ?? UNKNOWN_MEMBER;

  const positions = new Map<string, Map<string, number>>();
  for (const currency of orderedCurrencies) {
    const entries = [...(rawPositions.get(currency) ?? new Map<string, number>())]
      .filter(([, cents]) => cents !== 0)
      .sort(([a], [b]) => compareText(a, b));
    if (entries.length > 0) positions.set(currency, new Map(entries));
  }

  const plan: GroupSettlementPlanRow[] = [];
  for (const currency of orderedCurrencies) {
    const currencyPositions = rawPositions.get(currency);
    if (!currencyPositions) continue;

    const debtors: Balance[] = [];
    const creditors: Balance[] = [];
    for (const [id, cents] of currencyPositions) {
      if (cents < 0) debtors.push({ id, name: nameOf(id), cents: -cents });
      else if (cents > 0) creditors.push({ id, name: nameOf(id), cents });
    }
    debtors.sort(compareBalances);
    creditors.sort(compareBalances);

    let debtorIndex = 0;
    let creditorIndex = 0;
    while (debtorIndex < debtors.length && creditorIndex < creditors.length) {
      const debtor = debtors[debtorIndex];
      const creditor = creditors[creditorIndex];
      if (!debtor || !creditor) break;
      const amountCents = Math.min(debtor.cents, creditor.cents);
      if (amountCents > 0) {
        plan.push({
          debtorId: debtor.id,
          debtorName: debtor.name,
          creditorId: creditor.id,
          creditorName: creditor.name,
          currency,
          amountCents,
        });
      }
      debtor.cents -= amountCents;
      creditor.cents -= amountCents;
      if (debtor.cents === 0) debtorIndex += 1;
      if (creditor.cents === 0) creditorIndex += 1;
    }
  }

  // People read the plan by name, not by UUID; ids break ties deterministically.
  plan.sort(
    (a, b) =>
      compareText(a.debtorName, b.debtorName) ||
      compareText(a.creditorName, b.creditorName) ||
      compareText(a.currency, b.currency) ||
      compareText(a.debtorId, b.debtorId) ||
      compareText(a.creditorId, b.creditorId),
  );

  return { positions, plan };
}

export function buildGroupLedger(input: GroupLedgerInput): GroupLedger {
  const { expenses, names } = input;
  const payments = input.payments ?? [];

  const rawPositions = new Map<string, Map<string, number>>();

  for (const expense of expenses) {
    if (!rawPositions.has(expense.currency)) rawPositions.set(expense.currency, new Map());
    for (const split of expense.splits) {
      // The payer's own share is never a debt, whatever its amount.
      if (split.userId === expense.paidById) continue;
      const cents = toCents(split.amount);
      if (cents === 0) continue;
      addGroupPosition(rawPositions, expense.currency, split.userId, -cents);
      addGroupPosition(rawPositions, expense.currency, expense.paidById, cents);
    }
  }

  for (const payment of payments) {
    if (!rawPositions.has(payment.currency)) rawPositions.set(payment.currency, new Map());
    if (payment.fromUserId === payment.toUserId) continue;
    const cents = toCents(payment.amount);
    if (cents === 0) continue;
    addGroupPosition(rawPositions, payment.currency, payment.fromUserId, cents);
    addGroupPosition(rawPositions, payment.currency, payment.toUserId, -cents);
  }

  return simplifyGroupPositions(rawPositions, names);
}
