import { describe, expect, it, vi } from 'vitest';

import { Prisma } from '@/lib/generated/prisma/client';
import { fetchExchangeRateServer } from '@/lib/rates-server';
import {
  prefetchGroupConvertedRates,
  resolveGroupConvertedPlan,
  resolveGroupConvertedPlanWithRates,
  type GroupConvertedPlanSource,
} from './group-converted-plan-server';

vi.mock('@/lib/rates-server', () => ({ fetchExchangeRateServer: vi.fn() }));

const names = new Map([
  ['alex', 'Alex'],
  ['bea', 'Bea'],
]);
const createdAt = new Date('2026-01-01T00:00:00Z');

function source(overrides: Partial<GroupConvertedPlanSource> = {}): GroupConvertedPlanSource {
  const expenses = overrides.expenses ?? [
    {
      amount: new Prisma.Decimal('100'),
      currency: 'USD',
      rate: null,
      rateToCurrency: null,
      createdAt,
    },
  ];
  return {
    sharedCurrency: 'HKD',
    names,
    expenses,
    snapshotExpenses:
      overrides.snapshotExpenses ??
      expenses.map((expense) => ({
        note: null,
        occurredAt: createdAt,
        createdAt,
        currency: expense.currency,
        amount: expense.amount,
        paidById: 'alex',
        splits: [
          { userId: 'alex', amount: '0' },
          { userId: 'bea', amount: expense.amount },
        ],
      })),
    payments: [],
    ...overrides,
  };
}

describe('group converted plan server helpers', () => {
  it('does not fetch rates when a legacy non-shared payment makes the plan unavailable', async () => {
    const fetchRate = vi.fn().mockResolvedValue({ rate: 7.8 });
    const result = await resolveGroupConvertedPlan(
      source({
        payments: [
          {
            id: 'p1',
            fromUserId: 'bea',
            toUserId: 'alex',
            amount: new Prisma.Decimal('10'),
            currency: 'USD',
            occurredAt: createdAt,
            note: null,
            createdById: null,
          },
        ],
      }),
      fetchRate,
    );

    expect(fetchRate).not.toHaveBeenCalled();
    expect(result.converted).toMatchObject({
      ok: false,
      reason: 'non-shared-payments',
      nonSharedPaymentCurrencies: ['USD'],
    });
  });

  it('prefetches fallback rates for active currencies', async () => {
    const fetchRate = vi.fn().mockResolvedValue({ rate: 7.8 });
    const rates = await prefetchGroupConvertedRates(source(), fetchRate);

    expect(fetchRate).toHaveBeenCalledWith('USD', 'HKD');
    expect(rates.get('USD')).toEqual({ rate: '7.8', toCurrency: 'HKD' });
  });

  it('builds with prefetched rates and never fetches', async () => {
    const result = resolveGroupConvertedPlanWithRates(
      source(),
      new Map([['USD', { rate: '7.8', toCurrency: 'HKD' }]]),
    );

    expect(fetchExchangeRateServer).not.toHaveBeenCalled();
    expect(result.converted.ok).toBe(true);
    if (!result.converted.ok) return;
    expect(result.converted.plan).toEqual([
      {
        debtorId: 'bea',
        debtorName: 'Bea',
        creditorId: 'alex',
        creditorName: 'Alex',
        currency: 'HKD',
        amountCents: 78_000,
      },
    ]);
  });

  it('treats a currency absent from prefetched rates as unavailable', () => {
    const result = resolveGroupConvertedPlanWithRates(source(), new Map());

    expect(result.converted).toMatchObject({
      ok: false,
      reason: 'missing-rates',
      missingCurrencies: ['USD'],
    });
  });
});
