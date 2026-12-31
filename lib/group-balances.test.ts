import { Prisma } from '@/lib/generated/prisma/client';
import { describe, expect, it } from 'vitest';

import type { GroupCurrencyRate } from './group-currency';
import { buildGroupConvertedPlan } from './group-converted-plan';
import { summarizeGroupBalances, type GroupExpenseRow } from './group-balances';
import type { GroupLedgerExpense, GroupLedgerPayment } from './group-ledger';

const d = (n: string) => new Prisma.Decimal(n);

const names = new Map([
  ['me', 'Me'],
  ['a', 'Alex'],
  ['b', 'Bea'],
]);

function expense(input: {
  amount: string;
  currency?: string;
  rate?: string | null;
  rateToCurrency?: string | null;
  paidById: string;
  splits: [userId: string, amount: string][];
  createdAt?: Date;
}): { ledgerExpense: GroupLedgerExpense; row: GroupExpenseRow } {
  const currency = input.currency ?? 'HKD';
  const rate = input.rate ?? null;
  const rateToCurrency = input.rateToCurrency ?? (currency === 'HKD' ? null : 'HKD');
  const createdAt = input.createdAt ?? new Date('2026-11-01T00:00:00Z');
  return {
    ledgerExpense: {
      paidById: input.paidById,
      currency,
      createdAt,
      splits: input.splits.map(([userId, amount]) => ({ userId, amount })),
    },
    row: { amount: d(input.amount), currency, rate, rateToCurrency, createdAt },
  };
}

function summarize(
  items: ReturnType<typeof expense>[],
  viewerId: string,
  sharedCurrency: string,
  payments: GroupLedgerPayment[] = [],
  rates?: ReadonlyMap<string, GroupCurrencyRate | null>,
) {
  const resolved =
    rates ??
    new Map<string, GroupCurrencyRate | null>(
      items
        .filter((item) => item.row.rate && item.row.currency !== sharedCurrency)
        .map((item) => [item.row.currency, { rate: item.row.rate!, toCurrency: sharedCurrency }]),
    );
  const converted = buildGroupConvertedPlan({
    expenses: items.map((item) => item.ledgerExpense),
    payments,
    names,
    sharedCurrency,
    rates: resolved,
  });
  return summarizeGroupBalances(
    items.map((item) => item.row),
    viewerId,
    sharedCurrency,
    resolved,
    converted.ok ? (converted.positions.get(sharedCurrency) ?? new Map()) : null,
    converted.ok ? null : converted.reason,
  );
}

describe('summarizeGroupBalances', () => {
  const dinner = expense({
    amount: '150',
    paidById: 'me',
    splits: [
      ['me', '50'],
      ['a', '50'],
      ['b', '50'],
    ],
  });

  it('counts the whole expense once in the group total', () => {
    expect(summarize([dinner], 'me', 'HKD').total.toFixed(2)).toBe('150.00');
  });

  it('reports each member full group position in viewer currency', () => {
    const result = summarize([dinner], 'me', 'HKD');

    expect(result.owedToViewer.toFixed(2)).toBe('100.00');
    expect(result.viewerOwes.toFixed(2)).toBe('0.00');
    expect(result.memberNets.get('me')?.toFixed(2)).toBe('100.00');
    expect(result.memberNets.get('a')?.toFixed(2)).toBe('-50.00');
    expect(result.memberNets.get('b')?.toFixed(2)).toBe('-50.00');
  });

  it('adds nothing for an expense held only by its payer', () => {
    const solo = expense({
      amount: '92.01',
      paidById: 'me',
      splits: [['me', '92.01']],
    });
    const result = summarize([solo], 'me', 'HKD');

    expect(result.total.toFixed(2)).toBe('92.01');
    expect(result.owedToViewer.toFixed(2)).toBe('0.00');
    expect(result.memberNets.has('me')).toBe(false);
  });

  it('converts foreign positions with the ledger rate', () => {
    const trip = expense({
      amount: '100',
      currency: 'USD',
      rate: '7.8',
      paidById: 'a',
      splits: [
        ['a', '50'],
        ['me', '50'],
      ],
    });
    const result = summarize([trip], 'me', 'HKD');

    expect(result.total.toFixed(2)).toBe('780.00');
    expect(result.viewerOwes.toFixed(2)).toBe('390.00');
    expect(result.owedToViewer.toFixed(2)).toBe('0.00');
    expect(result.memberNets.get('a')?.toFixed(2)).toBe('390.00');
    expect(result.memberNets.get('me')?.toFixed(2)).toBe('-390.00');
  });

  it('nets group payments into positions and the viewer balance', () => {
    const result = summarize([dinner], 'me', 'HKD', [
      { fromUserId: 'a', toUserId: 'me', currency: 'HKD', amount: '30' },
    ]);

    expect(result.owedToViewer.toFixed(2)).toBe('70.00');
    expect(result.memberNets.get('a')?.toFixed(2)).toBe('-20.00');
    expect(result.memberNets.get('b')?.toFixed(2)).toBe('-50.00');
  });

  it('sums positions across currencies after converting each to viewer currency', () => {
    const local = expense({
      amount: '150',
      paidById: 'me',
      splits: [
        ['me', '50'],
        ['a', '100'],
      ],
    });
    const usd = expense({
      amount: '10',
      currency: 'USD',
      rate: '7.8',
      createdAt: new Date('2026-11-02T00:00:00Z'),
      paidById: 'a',
      splits: [
        ['a', '5'],
        ['me', '5'],
      ],
    });
    const result = summarize([local, usd], 'me', 'HKD');

    // Me: +100 HKD locally, -5 USD (= -39 HKD) owed to Alex → net +61 HKD.
    expect(result.owedToViewer.toFixed(2)).toBe('61.00');
    expect(result.viewerOwes.toFixed(2)).toBe('0.00');
    expect(result.memberNets.get('me')?.toFixed(2)).toBe('61.00');
    expect(result.memberNets.get('a')?.toFixed(2)).toBe('-61.00');
    expect(result.unconvertedCurrencies).toEqual([]);
    expect(result.unavailableReason).toBeNull();
  });

  it('converts into the group shared currency using resolved rates', () => {
    const usd = expense({
      amount: '10',
      currency: 'USD',
      rate: '7.8',
      paidById: 'a',
      splits: [
        ['a', '5'],
        ['me', '5'],
      ],
    });
    const result = summarize(
      [usd],
      'me',
      'HKD',
      [],
      new Map([['USD', { rate: '7.8', toCurrency: 'HKD' }]]),
    );

    expect(result.total.toFixed(2)).toBe('78.00');
    expect(result.viewerOwes.toFixed(2)).toBe('39.00');
    expect(result.unconvertedCurrencies).toEqual([]);
  });

  it('skips unconverted currencies and reports them instead of faking one-to-one', () => {
    const jpy = expense({
      amount: '1000',
      currency: 'JPY',
      rate: null,
      rateToCurrency: null,
      paidById: 'a',
      splits: [
        ['a', '500'],
        ['me', '500'],
      ],
    });
    const result = summarize(
      [jpy],
      'me',
      'HKD',
      [],
      new Map<string, GroupCurrencyRate | null>([['JPY', null]]),
    );

    expect(result.total.toFixed(2)).toBe('0.00');
    expect(result.memberNets.has('me')).toBe(false);
    expect(result.viewerOwes.toFixed(2)).toBe('0.00');
    expect(result.unconvertedCurrencies).toEqual(['JPY']);
    expect(result.unavailableReason).toBe('missing-rates');
  });

  it('leaves member nets empty when legacy non-shared payments make converted balances unavailable', () => {
    const result = summarize([dinner], 'me', 'HKD', [
      { fromUserId: 'a', toUserId: 'me', currency: 'USD', amount: '5' },
    ]);

    expect(result.memberNets.size).toBe(0);
    expect(result.owedToViewer.toFixed(2)).toBe('0.00');
    expect(result.viewerOwes.toFixed(2)).toBe('0.00');
    expect(result.unavailableReason).toBe('non-shared-payments');
  });

  it('rounds converted plan positions with exact cent math', () => {
    const cny = expense({
      amount: '3.33',
      currency: 'CNY',
      rate: '1.005',
      paidById: 'a',
      splits: [
        ['a', '1.00'],
        ['me', '2.33'],
      ],
    });
    const result = summarize(
      [cny],
      'me',
      'HKD',
      [],
      new Map([['CNY', { rate: '1.005', toCurrency: 'HKD' }]]),
    );

    expect(result.total.toFixed(2)).toBe('3.35');
    expect(result.viewerOwes.toFixed(2)).toBe('2.34');
  });
});
