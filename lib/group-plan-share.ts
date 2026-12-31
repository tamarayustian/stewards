import type { Prisma } from '@/lib/generated/prisma/client';

import { formatDay } from '@/lib/balance-math';
import { convertCentsToTarget, type GroupCurrencyRate } from '@/lib/group-currency';
import { formatMoney } from '@/lib/money';
import { toCents } from '@/lib/settlements';

/**
 * Pure, client-safe builder for frozen group-plan snapshots and their WhatsApp
 * message. No user IDs or contact details reach the snapshot or message.
 */

export type GroupPlanShareRow = {
  debtorId: string;
  debtorName: string;
  creditorId: string;
  creditorName: string;
  currency: string;
  amountCents: number;
};

export type GroupPlanShareExpense = {
  note: string | null;
  occurredAt: Date | null;
  createdAt: Date;
  currency: string;
  amount: Prisma.Decimal | string;
  paidById: string;
  splits: { userId: string; amount: Prisma.Decimal | string }[];
};

export type GroupPlanShareSnapshotExpense = {
  note: string | null;
  occurredAt: string;
  currency: string;
  amountCents: number;
  paidByName: string;
  splits: { name: string; amountCents: number }[];
};

export type GroupPlanShareSnapshotPlanRow = {
  debtorName: string;
  creditorName: string;
  currency: string;
  amountCents: number;
  convertedCents: number | null;
};

export type GroupPlanShareReceiverTotal = {
  name: string;
  currency: string;
  amountCents: number;
};

export type GroupPlanShareReceiverConvertedTotal = {
  name: string;
  convertedCents: number | null;
};

export type GroupPlanView = 'converted' | 'native';

export type GroupPlanShareSnapshotV1 = {
  version: 1;
  groupName: string;
  sharedCurrency: string;
  sharedAt: string;
  expiresAt: string;
  members: { name: string }[];
  expenses: GroupPlanShareSnapshotExpense[];
  plan: GroupPlanShareSnapshotPlanRow[];
  rates: Record<string, GroupCurrencyRate | null>;
  receiverTotals: GroupPlanShareReceiverTotal[];
  receiverConvertedTotals: GroupPlanShareReceiverConvertedTotal[];
};

export type GroupPlanShareSnapshotV2 = Omit<GroupPlanShareSnapshotV1, 'version'> & {
  version: 2;
  planView: GroupPlanView;
};

export type GroupPlanShareSnapshot = GroupPlanShareSnapshotV1 | GroupPlanShareSnapshotV2;

export type GroupPlanShareSnapshotInput = {
  groupName: string;
  sharedCurrency: string;
  sharedAt: Date;
  expiresAt: Date;
  memberIds: string[];
  names: ReadonlyMap<string, string>;
  expenses: readonly GroupPlanShareExpense[];
  plan: readonly GroupPlanShareRow[];
  rates: ReadonlyMap<string, GroupCurrencyRate | null>;
  planView: GroupPlanView;
};

const UNKNOWN_MEMBER = 'Unknown member';

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function sharedCurrencyCents(
  amountCents: number,
  currency: string,
  sharedCurrency: string,
  rates: ReadonlyMap<string, GroupCurrencyRate | null>,
): number | null {
  return convertCentsToTarget(amountCents, currency, sharedCurrency, rates.get(currency));
}

function buildLabels(input: GroupPlanShareSnapshotInput) {
  const fallbackNames = new Map<string, string>();
  for (const row of input.plan) {
    if (!fallbackNames.has(row.debtorId)) fallbackNames.set(row.debtorId, row.debtorName);
    if (!fallbackNames.has(row.creditorId)) fallbackNames.set(row.creditorId, row.creditorName);
  }

  const referenced = new Set<string>();
  const order: string[] = [];
  const add = (id: string) => {
    if (referenced.has(id)) return;
    referenced.add(id);
    order.push(id);
  };

  for (const id of input.memberIds) add(id);
  for (const expense of input.expenses) {
    add(expense.paidById);
    for (const split of expense.splits) add(split.userId);
  }
  for (const row of input.plan) {
    add(row.debtorId);
    add(row.creditorId);
  }

  // Member order first, then any other referenced user ID in sorted order.
  const memberSet = new Set(input.memberIds);
  const remaining = order.filter((id) => !memberSet.has(id)).sort(compareText);
  const ordered = [...new Set(input.memberIds), ...remaining];

  const counts = new Map<string, number>();
  const labels = new Map<string, string>();
  for (const id of ordered) {
    const raw = input.names.get(id) ?? fallbackNames.get(id) ?? UNKNOWN_MEMBER;
    const base = raw.trim() === '' ? UNKNOWN_MEMBER : raw;
    const count = (counts.get(base) ?? 0) + 1;
    counts.set(base, count);
    labels.set(id, count === 1 ? base : `${base} (${count})`);
  }

  return labels;
}

export function buildGroupPlanShareSnapshot(
  input: GroupPlanShareSnapshotInput,
): GroupPlanShareSnapshotV2 {
  const labels = buildLabels(input);
  const labelOf = (id: string, fallback?: string) => labels.get(id) ?? fallback ?? UNKNOWN_MEMBER;

  const memberIds = [...new Set(input.memberIds)];
  const members = memberIds.map((id) => ({ name: labelOf(id) }));

  const sortedExpenses = input.expenses
    .map((expense, index) => ({
      expense,
      index,
      effectiveAt: (expense.occurredAt ?? expense.createdAt).getTime(),
      createdAt: expense.createdAt.getTime(),
    }))
    .sort(
      (a, b) => b.effectiveAt - a.effectiveAt || b.createdAt - a.createdAt || a.index - b.index,
    );

  const expenses: GroupPlanShareSnapshotExpense[] = sortedExpenses.map(({ expense }) => ({
    note: expense.note,
    occurredAt: (expense.occurredAt ?? expense.createdAt).toISOString(),
    currency: expense.currency,
    amountCents: toCents(expense.amount),
    paidByName: labelOf(expense.paidById),
    splits: expense.splits
      .map((split) => ({
        name: labelOf(split.userId),
        amountCents: toCents(split.amount),
      }))
      .sort((a, b) => compareText(a.name, b.name)),
  }));

  const isNative = input.planView === 'native';
  const plan: GroupPlanShareSnapshotPlanRow[] = input.plan.map((row) => ({
    debtorName: labelOf(row.debtorId, row.debtorName),
    creditorName: labelOf(row.creditorId, row.creditorName),
    currency: row.currency,
    amountCents: row.amountCents,
    convertedCents: isNative
      ? null
      : sharedCurrencyCents(row.amountCents, row.currency, input.sharedCurrency, input.rates),
  }));

  const rateKeys = [...new Set([...input.rates.keys(), input.sharedCurrency])].sort(compareText);
  const rates: Record<string, GroupCurrencyRate | null> = {};
  for (const key of rateKeys) {
    if (key === input.sharedCurrency) {
      rates[key] = { rate: '1', toCurrency: input.sharedCurrency };
      continue;
    }
    const entry = input.rates.get(key);
    rates[key] = entry ? { rate: entry.rate, toCurrency: entry.toCurrency } : null;
  }

  const nativeByReceiver = new Map<string, Map<string, number>>();
  const convertedByReceiver = new Map<string, { total: number; unconvertible: boolean }>();
  for (const row of plan) {
    if (row.amountCents <= 0) continue;
    const perCurrency = nativeByReceiver.get(row.creditorName) ?? new Map<string, number>();
    perCurrency.set(row.currency, (perCurrency.get(row.currency) ?? 0) + row.amountCents);
    nativeByReceiver.set(row.creditorName, perCurrency);

    const converted = convertedByReceiver.get(row.creditorName) ?? {
      total: 0,
      unconvertible: false,
    };
    if (row.convertedCents === null) converted.unconvertible = true;
    else converted.total += row.convertedCents;
    convertedByReceiver.set(row.creditorName, converted);
  }

  const receiverTotals: GroupPlanShareReceiverTotal[] = [];
  for (const [name, perCurrency] of nativeByReceiver) {
    for (const [currency, amountCents] of perCurrency) {
      receiverTotals.push({ name, currency, amountCents });
    }
  }
  receiverTotals.sort((a, b) => compareText(a.name, b.name) || compareText(a.currency, b.currency));

  const receiverConvertedTotals: GroupPlanShareReceiverConvertedTotal[] = isNative
    ? []
    : [...convertedByReceiver.entries()]
        .map(([name, entry]) => ({
          name,
          convertedCents: entry.unconvertible ? null : entry.total,
        }))
        .sort((a, b) => compareText(a.name, b.name));

  return {
    version: 2,
    planView: input.planView,
    groupName: input.groupName,
    sharedCurrency: input.sharedCurrency,
    sharedAt: input.sharedAt.toISOString(),
    expiresAt: input.expiresAt.toISOString(),
    members,
    expenses,
    plan,
    rates,
    receiverTotals,
    receiverConvertedTotals,
  };
}

export function formatShareDateTime(input: Date | string): string {
  const date = typeof input === 'string' ? new Date(input) : input;
  const hours = String(date.getUTCHours()).padStart(2, '0');
  const minutes = String(date.getUTCMinutes()).padStart(2, '0');
  return `${formatDay(date)} ${hours}:${minutes} UTC`;
}

function money(cents: number, currency: string): string {
  return formatMoney(cents / 100, currency);
}

function receiverLine(
  snapshot: GroupPlanShareSnapshot,
  name: string,
  totals: GroupPlanShareReceiverTotal[],
  converted: GroupPlanShareReceiverConvertedTotal | undefined,
): string {
  const parts = totals.map((total) => money(total.amountCents, total.currency));
  const hasForeign = totals.some((total) => total.currency !== snapshot.sharedCurrency);
  let line = `${name}: ${parts.join(' + ')}`;
  if (hasForeign) {
    if (converted && converted.convertedCents !== null) {
      line += ` (≈ ${money(converted.convertedCents, snapshot.sharedCurrency)})`;
    } else {
      line += ' (converted total unavailable)';
    }
  }
  return line;
}

export function buildGroupPlanShareMessage(snapshot: GroupPlanShareSnapshot, url: string): string {
  const lines: string[] = [`Stewards — ${snapshot.groupName} settlement plan`, ''];
  const isNativeView = snapshot.version === 2 && snapshot.planView === 'native';

  if (snapshot.plan.length === 0) {
    lines.push("Everyone's square — nothing to send.");
  } else {
    for (const row of snapshot.plan) {
      let line = `${row.debtorName} → ${row.creditorName}: ${money(row.amountCents, row.currency)}`;
      if (row.currency !== snapshot.sharedCurrency && row.convertedCents !== null) {
        line += ` (≈ ${money(row.convertedCents, snapshot.sharedCurrency)})`;
      }
      lines.push(line);
    }
    lines.push('', 'To receive:');
    if (isNativeView) {
      const names = [...new Set(snapshot.receiverTotals.map((total) => total.name))];
      for (const name of names) {
        const totals = snapshot.receiverTotals.filter((total) => total.name === name);
        lines.push(
          `${name}: ${totals.map((total) => money(total.amountCents, total.currency)).join(' + ')}`,
        );
      }
    } else {
      for (const converted of snapshot.receiverConvertedTotals) {
        const totals = snapshot.receiverTotals.filter((total) => total.name === converted.name);
        lines.push(receiverLine(snapshot, converted.name, totals, converted));
      }
    }
  }

  lines.push(
    '',
    'View all expenses and the plan (read-only, no account needed):',
    url,
    '',
    `Snapshot shared ${formatDay(new Date(snapshot.sharedAt))} · link expires in 3 days.`,
  );

  return lines.join('\n');
}
