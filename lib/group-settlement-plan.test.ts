import { describe, expect, it } from 'vitest';

import { buildGroupSettlementPlan, type GroupPlanExpense } from './group-settlement-plan';

const day = (n: number) => new Date(Date.UTC(2026, 0, n));

function expense(
  paidById: string,
  currency: string,
  splits: [id: string, userId: string, amount: string, settledAmount?: string][],
  date = day(1),
): GroupPlanExpense {
  return {
    paidById,
    currency,
    occurredAt: date,
    createdAt: date,
    splits: splits.map(([id, userId, amount, settledAmount = '0']) => ({
      id,
      userId,
      amount,
      settledAmount,
    })),
  };
}

const names = new Map([
  ['alex', 'Alex'],
  ['bea', 'Bea'],
  ['cy', 'Cy'],
]);

describe('buildGroupSettlementPlan', () => {
  it('lists each debtor → creditor amount per currency, ignoring the payer share', () => {
    const plan = buildGroupSettlementPlan(
      [
        expense('alex', 'HKD', [
          ['s1', 'alex', '70'],
          ['s2', 'bea', '100'],
        ]),
        expense('alex', 'HKD', [
          ['s3', 'alex', '50'],
          ['s4', 'bea', '30'],
          ['s5', 'cy', '20'],
        ]),
        expense('bea', 'USD', [
          ['s6', 'bea', '60'],
          ['s7', 'alex', '40'],
        ]),
      ],
      names,
    );

    expect(plan.every((row) => row.debtorId !== row.creditorId)).toBe(true);
    expect(plan).toEqual([
      {
        debtorId: 'alex',
        debtorName: 'Alex',
        creditorId: 'bea',
        creditorName: 'Bea',
        currency: 'USD',
        amountCents: 40_00,
      },
      {
        debtorId: 'bea',
        debtorName: 'Bea',
        creditorId: 'alex',
        creditorName: 'Alex',
        currency: 'HKD',
        amountCents: 130_00,
      },
      {
        debtorId: 'cy',
        debtorName: 'Cy',
        creditorId: 'alex',
        creditorName: 'Alex',
        currency: 'HKD',
        amountCents: 20_00,
      },
    ]);
  });

  it('uses only the outstanding amount of a partially paid share', () => {
    const plan = buildGroupSettlementPlan(
      [
        expense('alex', 'HKD', [
          ['s1', 'alex', '40'],
          ['s2', 'bea', '100', '40'],
        ]),
      ],
      names,
    );

    expect(plan).toHaveLength(1);
    expect(plan[0]?.amountCents).toBe(60_00);
  });

  it('drops settled and zero shares', () => {
    const plan = buildGroupSettlementPlan(
      [
        expense('alex', 'HKD', [
          ['s1', 'alex', '30'],
          ['s2', 'bea', '100', '100'],
          ['s3', 'cy', '0'],
        ]),
      ],
      names,
    );

    expect(plan).toEqual([]);
  });

  it('keeps the same pair apart when they owe in two currencies', () => {
    const plan = buildGroupSettlementPlan(
      [
        expense('alex', 'HKD', [
          ['s1', 'alex', '10'],
          ['s2', 'bea', '10'],
        ]),
        expense('alex', 'JPY', [
          ['s3', 'alex', '20'],
          ['s4', 'bea', '200'],
        ]),
      ],
      names,
    );

    expect(plan.map((row) => [row.currency, row.amountCents])).toEqual([
      ['HKD', 10_00],
      ['JPY', 200_00],
    ]);
  });

  it('never emits a self-payment row for a positive payer self-share', () => {
    const plan = buildGroupSettlementPlan(
      [
        expense('alex', 'HKD', [
          ['s1', 'alex', '100'],
          ['s2', 'bea', '40'],
        ]),
      ],
      names,
    );

    expect(plan).toEqual([
      {
        debtorId: 'bea',
        debtorName: 'Bea',
        creditorId: 'alex',
        creditorName: 'Alex',
        currency: 'HKD',
        amountCents: 40_00,
      },
    ]);
  });

  it('falls back to a readable name for an unknown member', () => {
    const plan = buildGroupSettlementPlan(
      [
        expense('alex', 'HKD', [
          ['s1', 'alex', '20'],
          ['s2', 'ghost', '5'],
        ]),
      ],
      names,
    );

    expect(plan[0]?.debtorName).toBe('Unknown member');
  });
});
