import { describe, expect, it } from 'vitest';

import type { GroupCurrencyRate } from './group-currency';
import { buildGroupConvertedPlan, type GroupConvertedPlanInput } from './group-converted-plan';
import type { GroupLedgerExpense, GroupLedgerPayment } from './group-ledger';

const names = new Map([
  ['alex', 'Alex'],
  ['bea', 'Bea'],
  ['cy', 'Cy'],
]);

function expense(
  paidById: string,
  currency: string,
  splits: [userId: string, amount: string][],
): GroupLedgerExpense {
  return {
    paidById,
    currency,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    splits: splits.map(([userId, amount]) => ({ userId, amount })),
  };
}

function payment(
  fromUserId: string,
  toUserId: string,
  currency: string,
  amount: string,
): GroupLedgerPayment {
  return { fromUserId, toUserId, currency, amount };
}

function input(overrides: Partial<GroupConvertedPlanInput> = {}): GroupConvertedPlanInput {
  return {
    expenses: [],
    payments: [],
    names,
    sharedCurrency: 'HKD',
    rates: new Map<string, GroupCurrencyRate | null>(),
    ...overrides,
  };
}

describe('buildGroupConvertedPlan', () => {
  it('converts native plan rows into shared currency and applies shared payments', () => {
    const expenses = [
      expense('alex', 'USD', [
        ['alex', '0'],
        ['bea', '100'],
      ]),
      expense('bea', 'HKD', [
        ['bea', '0'],
        ['cy', '100'],
      ]),
    ];

    const withoutPayment = buildGroupConvertedPlan(
      input({
        expenses,
        sharedCurrency: 'HKD',
        rates: new Map([['USD', { rate: '7.8', toCurrency: 'HKD' }]]),
      }),
    );

    expect(withoutPayment.ok).toBe(true);
    if (!withoutPayment.ok) return;
    expect(withoutPayment.plan).toEqual([
      {
        debtorId: 'bea',
        debtorName: 'Bea',
        creditorId: 'alex',
        creditorName: 'Alex',
        currency: 'HKD',
        amountCents: 680_00,
      },
      {
        debtorId: 'cy',
        debtorName: 'Cy',
        creditorId: 'alex',
        creditorName: 'Alex',
        currency: 'HKD',
        amountCents: 100_00,
      },
    ]);
    expect(withoutPayment.nativePlan).toEqual([
      {
        debtorId: 'bea',
        debtorName: 'Bea',
        creditorId: 'alex',
        creditorName: 'Alex',
        currency: 'USD',
        amountCents: 100_00,
      },
      {
        debtorId: 'cy',
        debtorName: 'Cy',
        creditorId: 'bea',
        creditorName: 'Bea',
        currency: 'HKD',
        amountCents: 100_00,
      },
    ]);
    const positions = withoutPayment.positions.get('HKD');
    expect([...(positions ?? new Map()).values()].reduce((sum, cents) => sum + cents, 0)).toBe(0);

    const withPayment = buildGroupConvertedPlan(
      input({
        expenses,
        payments: [payment('bea', 'alex', 'HKD', '300')],
        sharedCurrency: 'HKD',
        rates: new Map([['USD', { rate: '7.8', toCurrency: 'HKD' }]]),
      }),
    );

    expect(withPayment.ok).toBe(true);
    if (!withPayment.ok) return;
    expect(withPayment.plan).toEqual([
      {
        debtorId: 'bea',
        debtorName: 'Bea',
        creditorId: 'alex',
        creditorName: 'Alex',
        currency: 'HKD',
        amountCents: 380_00,
      },
      {
        debtorId: 'cy',
        debtorName: 'Cy',
        creditorId: 'alex',
        creditorName: 'Alex',
        currency: 'HKD',
        amountCents: 100_00,
      },
    ]);
    expect(withPayment.positions.get('HKD')).toEqual(
      new Map([
        ['alex', 480_00],
        ['bea', -380_00],
        ['cy', -100_00],
      ]),
    );
    expect(withPayment.isIdentity).toBe(false);
  });

  it('is an identity for a single shared-currency group', () => {
    const result = buildGroupConvertedPlan(
      input({
        expenses: [
          expense('alex', 'HKD', [
            ['alex', '0'],
            ['bea', '100'],
          ]),
        ],
        payments: [payment('bea', 'alex', 'HKD', '40')],
        sharedCurrency: 'HKD',
      }),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.isIdentity).toBe(true);
    expect(result.plan).toEqual([
      {
        debtorId: 'bea',
        debtorName: 'Bea',
        creditorId: 'alex',
        creditorName: 'Alex',
        currency: 'HKD',
        amountCents: 60_00,
      },
    ]);
    expect(result.nativePlan).toEqual([
      {
        debtorId: 'bea',
        debtorName: 'Bea',
        creditorId: 'alex',
        creditorName: 'Alex',
        currency: 'HKD',
        amountCents: 100_00,
      },
    ]);
  });

  it('is unavailable when a native row currency lacks a usable rate', () => {
    const result = buildGroupConvertedPlan(
      input({
        expenses: [
          expense('alex', 'USD', [
            ['alex', '0'],
            ['bea', '100'],
          ]),
        ],
        sharedCurrency: 'HKD',
        rates: new Map([['USD', null]]),
      }),
    );

    expect(result).toMatchObject({
      ok: false,
      reason: 'missing-rates',
      missingCurrencies: ['USD'],
      positions: null,
      isIdentity: false,
    });
    expect(result.nativePlan).toHaveLength(1);
  });

  it('is unavailable when any active group payment is in another currency', () => {
    const result = buildGroupConvertedPlan(
      input({
        expenses: [
          expense('alex', 'USD', [
            ['alex', '0'],
            ['bea', '100'],
          ]),
        ],
        payments: [payment('bea', 'alex', 'USD', '10')],
        sharedCurrency: 'HKD',
        rates: new Map([['USD', { rate: '7.8', toCurrency: 'HKD' }]]),
      }),
    );

    expect(result).toMatchObject({
      ok: false,
      reason: 'non-shared-payments',
      missingCurrencies: [],
      nonSharedPaymentCurrencies: ['USD'],
      positions: null,
      isIdentity: false,
    });
    // The legacy native-currency payment still reduces the native reference plan.
    expect(result.nativePlan).toEqual([
      {
        debtorId: 'bea',
        debtorName: 'Bea',
        creditorId: 'alex',
        creditorName: 'Alex',
        currency: 'USD',
        amountCents: 90_00,
      },
    ]);
  });

  it('keeps shared-currency payments out of the native plan', () => {
    const result = buildGroupConvertedPlan(
      input({
        expenses: [
          expense('alex', 'USD', [
            ['alex', '0'],
            ['bea', '100'],
          ]),
        ],
        payments: [payment('bea', 'alex', 'HKD', '300')],
        sharedCurrency: 'HKD',
        rates: new Map([['USD', { rate: '7.8', toCurrency: 'HKD' }]]),
      }),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.nativePlan).toEqual([
      {
        debtorId: 'bea',
        debtorName: 'Bea',
        creditorId: 'alex',
        creditorName: 'Alex',
        currency: 'USD',
        amountCents: 100_00,
      },
    ]);
    expect(result.plan).toEqual([
      {
        debtorId: 'bea',
        debtorName: 'Bea',
        creditorId: 'alex',
        creditorName: 'Alex',
        currency: 'HKD',
        amountCents: 480_00,
      },
    ]);
  });

  it('rounds converted rows half-up to cents without residual drift and deterministically', () => {
    const expenses = [
      expense('alex', 'CNY', [
        ['alex', '0'],
        ['bea', '3.33'],
      ]),
      expense('alex', 'CNY', [
        ['alex', '0'],
        ['cy', '1.01'],
      ]),
    ];
    const rates = new Map([['CNY', { rate: '1.005', toCurrency: 'HKD' }]]);

    const first = buildGroupConvertedPlan(input({ expenses, rates }));
    const reversed = buildGroupConvertedPlan(input({ expenses: [...expenses].reverse(), rates }));

    expect(first).toEqual(reversed);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.plan).toEqual([
      {
        debtorId: 'bea',
        debtorName: 'Bea',
        creditorId: 'alex',
        creditorName: 'Alex',
        currency: 'HKD',
        amountCents: 335,
      },
      {
        debtorId: 'cy',
        debtorName: 'Cy',
        creditorId: 'alex',
        creditorName: 'Alex',
        currency: 'HKD',
        amountCents: 102,
      },
    ]);
    expect(first.positions.get('HKD')).toEqual(
      new Map([
        ['alex', 437],
        ['bea', -335],
        ['cy', -102],
      ]),
    );
  });
});
