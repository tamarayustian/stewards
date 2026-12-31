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
  /** Exchange-rate snapshot for viewer-currency display; null for same-currency or legacy rows. */
  rate?: Prisma.Decimal | string | null;
  /** Currency `rate` converts to; null for same-currency or legacy rows. */
  rateToCurrency?: string | null;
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
  /** currency -> latest non-null active expense rate in that currency, or null. */
  rates: Map<string, string | null>;
};

export type GroupLedgerInput = {
  expenses: readonly GroupLedgerExpense[];
  payments?: readonly GroupLedgerPayment[];
  names: ReadonlyMap<string, string>;
};

const UNKNOWN_MEMBER = 'Unknown member';

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function addPosition(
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

function rateText(rate: Prisma.Decimal | string): string {
  return typeof rate === 'string' ? rate : rate.toString();
}

type Balance = { id: string; name: string; cents: number };

const compareBalances = (a: Balance, b: Balance): number =>
  b.cents - a.cents || compareText(a.name, b.name) || compareText(a.id, b.id);

export function buildGroupLedger(input: GroupLedgerInput): GroupLedger {
  const { expenses, names } = input;
  const payments = input.payments ?? [];

  const currencies = new Set<string>();
  const rawPositions = new Map<string, Map<string, number>>();
  const ratesByCurrency = new Map<string, { at: Date; rate: string }>();

  for (const expense of expenses) {
    currencies.add(expense.currency);

    if (expense.rate != null) {
      const rate = rateText(expense.rate);
      const existing = ratesByCurrency.get(expense.currency);
      if (
        !existing ||
        expense.createdAt.getTime() > existing.at.getTime() ||
        (expense.createdAt.getTime() === existing.at.getTime() &&
          compareText(rate, existing.rate) > 0)
      ) {
        ratesByCurrency.set(expense.currency, { at: expense.createdAt, rate });
      }
    }

    for (const split of expense.splits) {
      // The payer's own share is never a debt, whatever its amount.
      if (split.userId === expense.paidById) continue;
      const cents = toCents(split.amount);
      if (cents === 0) continue;
      addPosition(rawPositions, expense.currency, split.userId, -cents);
      addPosition(rawPositions, expense.currency, expense.paidById, cents);
    }
  }

  for (const payment of payments) {
    currencies.add(payment.currency);
    if (payment.fromUserId === payment.toUserId) continue;
    const cents = toCents(payment.amount);
    if (cents === 0) continue;
    addPosition(rawPositions, payment.currency, payment.fromUserId, cents);
    addPosition(rawPositions, payment.currency, payment.toUserId, -cents);
  }

  const orderedCurrencies = [...currencies].sort(compareText);
  const nameOf = (id: string) => names.get(id) ?? UNKNOWN_MEMBER;

  const positions = new Map<string, Map<string, number>>();
  const rates = new Map<string, string | null>();
  for (const currency of orderedCurrencies) {
    const entries = [...(rawPositions.get(currency) ?? new Map<string, number>())]
      .filter(([, cents]) => cents !== 0)
      .sort(([a], [b]) => compareText(a, b));
    if (entries.length > 0) positions.set(currency, new Map(entries));
    rates.set(currency, ratesByCurrency.get(currency)?.rate ?? null);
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

  return { positions, plan, rates };
}
