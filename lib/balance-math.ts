import type { Prisma } from '@/lib/generated/prisma/client';
import { Prisma as PrismaValue } from '@/lib/generated/prisma/browser';
import { CURRENCIES, type Currency } from '@/lib/currencies';
import { formatExpenseDay } from '@/lib/expense-date';
import { formatMoney } from '@/lib/money';
import {
  hasPaymentDetails,
  paymentLines,
  NO_PAYMENT_DETAILS,
  type PaymentDetails,
} from '@/lib/payments';

export type Direction = 'theyOweMe' | 'iOweThem';

export interface Counterparty {
  id: string;
  name: string;
  phone: string | null;
  isRegistered: boolean;
}

export interface ShareRow {
  splitId: string;
  expenseId: string;
  date: Date;
  note: string | null;
  /** The expense total, for context beside the share. */
  amount: Prisma.Decimal;
  currency: string;
  /** What is still owed on this share (`amount - settledAmount`), not the original split. */
  splitAmount: Prisma.Decimal;
  /** `splitAmount` in the viewer's home currency. */
  convertedAmount: Prisma.Decimal;
  party: Counterparty;
  /** Set for a simplified group transfer; direct expense rows leave it unset. */
  groupId?: string | null;
  groupName?: string | null;
}

export interface PairSummary {
  counterparty: Counterparty;
  amountOwedToMe: Prisma.Decimal;
  amountIOwe: Prisma.Decimal;
  net: Prisma.Decimal;
  unsettledCount: number;
  iOweCount: number;
}

export interface PairItem {
  id: string;
  expenseId: string;
  date: Date;
  note: string | null;
  /** The expense total. */
  amount: number;
  currency: string;
  /** The viewer's outstanding share; plain `number` so it survives Server→Client serialization. */
  myShare: number;
  /** The counterparty's outstanding share; plain `number` for the same reason. */
  theirShare: number;
  convertedAmount: number;
  direction: Direction;
  /** Set on simplified group transfer rows (not per-expense pair debt). */
  groupId?: string | null;
  groupName?: string | null;
}

export type PairGroupBalance = {
  groupId: string;
  groupName: string;
  currency: string;
  direction: Direction;
  /** Native amount outstanding on the simplified transfer. */
  amount: number;
  /** `amount` in the viewer's home currency. */
  convertedAmount: number;
};

export interface PairDetail {
  counterparty: Counterparty;
  items: PairItem[];
  /** Simplified group transfers involving this pair, kept separate from direct expenses. */
  groupBalances: PairGroupBalance[];
  amountOwedToMe: Prisma.Decimal;
  amountIOwe: Prisma.Decimal;
  net: Prisma.Decimal;
}

export function computePairSummaries(owedToMe: ShareRow[], iOwe: ShareRow[]): PairSummary[] {
  const byParty = new Map<string, PairSummary>();

  const upsert = (party: Counterparty): PairSummary => {
    let entry = byParty.get(party.id);
    if (!entry) {
      entry = {
        counterparty: party,
        amountOwedToMe: new PrismaValue.Decimal(0),
        amountIOwe: new PrismaValue.Decimal(0),
        net: new PrismaValue.Decimal(0),
        unsettledCount: 0,
        iOweCount: 0,
      };
      byParty.set(party.id, entry);
    }
    return entry;
  };

  for (const row of owedToMe) {
    const entry = upsert(row.party);
    entry.amountOwedToMe = entry.amountOwedToMe.plus(row.convertedAmount);
    entry.unsettledCount += 1;
  }
  for (const row of iOwe) {
    const entry = upsert(row.party);
    entry.amountIOwe = entry.amountIOwe.plus(row.convertedAmount);
    entry.iOweCount += 1;
  }

  const summaries = [...byParty.values()];
  for (const entry of summaries) {
    entry.net = entry.amountOwedToMe.minus(entry.amountIOwe);
  }
  return summaries;
}

export function buildPairDetail(
  counterparty: Counterparty,
  owedToMe: ShareRow[],
  iOwe: ShareRow[],
): PairDetail {
  const items: PairItem[] = [
    ...owedToMe.map((row) => ({
      id: row.splitId,
      expenseId: row.expenseId,
      date: row.date,
      note: row.note,
      amount: Number(row.amount),
      currency: row.currency,
      myShare: 0,
      theirShare: Number(row.splitAmount),
      convertedAmount: Number(row.convertedAmount),
      direction: 'theyOweMe' as const,
      ...(row.groupId ? { groupId: row.groupId, groupName: row.groupName ?? null } : {}),
    })),
    ...iOwe.map((row) => ({
      id: row.splitId,
      expenseId: row.expenseId,
      date: row.date,
      note: row.note,
      amount: Number(row.amount),
      currency: row.currency,
      myShare: Number(row.splitAmount),
      theirShare: 0,
      convertedAmount: Number(row.convertedAmount),
      direction: 'iOweThem' as const,
      ...(row.groupId ? { groupId: row.groupId, groupName: row.groupName ?? null } : {}),
    })),
  ].sort((a, b) => a.date.getTime() - b.date.getTime());

  const groupBalances: PairGroupBalance[] = [
    ...owedToMe.flatMap((row) =>
      row.groupId
        ? [
            {
              groupId: row.groupId,
              groupName: row.groupName ?? 'Group',
              currency: row.currency,
              direction: 'theyOweMe' as const,
              amount: Number(row.splitAmount),
              convertedAmount: Number(row.convertedAmount),
            },
          ]
        : [],
    ),
    ...iOwe.flatMap((row) =>
      row.groupId
        ? [
            {
              groupId: row.groupId,
              groupName: row.groupName ?? 'Group',
              currency: row.currency,
              direction: 'iOweThem' as const,
              amount: Number(row.splitAmount),
              convertedAmount: Number(row.convertedAmount),
            },
          ]
        : [],
    ),
  ].sort(
    (a, b) =>
      a.groupName.localeCompare(b.groupName) ||
      a.currency.localeCompare(b.currency) ||
      a.direction.localeCompare(b.direction),
  );

  const amountOwedToMe = owedToMe.reduce(
    (sum, row) => sum.plus(row.convertedAmount),
    new PrismaValue.Decimal(0),
  );
  const amountIOwe = iOwe.reduce(
    (sum, row) => sum.plus(row.convertedAmount),
    new PrismaValue.Decimal(0),
  );

  return {
    counterparty,
    items,
    groupBalances,
    amountOwedToMe,
    amountIOwe,
    net: amountOwedToMe.minus(amountIOwe),
  };
}

export function formatDay(date: Date) {
  return formatExpenseDay(date);
}

function formatRate(rate: number): string {
  if (rate < 0.01) return rate.toFixed(4);
  if (rate < 1) return rate.toFixed(3);
  return rate.toFixed(2);
}

export function buildWhatsAppDraft(
  name: string,
  items: PairItem[],
  origin: string,
  viewerCurrency: Currency = 'HKD',
  payment: PaymentDetails = NO_PAYMENT_DETAILS,
) {
  const owedToMe = items.filter((item) => item.direction === 'theyOweMe');
  const total = owedToMe.reduce((sum, item) => sum + item.convertedAmount, 0);
  const count = owedToMe.length;
  const hasGroupBalances = owedToMe.some((item) => Boolean(item.groupId));
  const lines = owedToMe.map((item) => {
    const original = formatMoney(item.theirShare, item.currency);
    const label = item.groupId
      ? (item.groupName ?? 'Group balance')
      : `${formatDay(item.date)} · ${item.note ?? 'Expense'}`;
    if (item.currency === viewerCurrency) {
      return `${label} · ${original}`;
    }
    const rate = item.convertedAmount / item.theirShare;
    const converted = formatMoney(item.convertedAmount, viewerCurrency);
    return `${label} · ${original} ≈ ${converted} (rate ${formatRate(rate)})`;
  });
  const itemWord = hasGroupBalances
    ? count === 1
      ? 'item'
      : 'items'
    : count === 1
      ? 'expense'
      : 'expenses';
  return [
    `Hi ${name}! Here's a quick recap of the ${hasGroupBalances ? 'expenses and group balances' : 'expenses'} we've split — ${formatMoney(total, viewerCurrency)} across ${count} ${itemWord}:`,
    ...lines,
    '',
    // FPS and PayMe settle in HKD, so they only ride along when every debt is HKD.
    ...(owedToMe.every((item) => item.currency === 'HKD') && hasPaymentDetails(payment)
      ? [`You can settle whenever you're ready:`, ...paymentLines(payment), '']
      : []),
    'Thanks!',
    `Summarized with Stewards — ${origin}/`,
  ].join('\n');
}

export function waMeNumber(phone: string) {
  return phone.replace(/\D/g, '');
}
