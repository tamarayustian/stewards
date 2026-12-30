import { describe, expect, it } from 'vitest';

import { buildGroupSettlementPlan, type GroupPlanExpense } from './group-settlement-plan';

const day = (n: number) => new Date(Date.UTC(2026, 0, n));

function expense(
  paidById: string,
  currency: string,
  splits: [userId: string, amount: string, settledAmount?: string][],
  date = day(1),
): GroupPlanExpense {
  return {
    paidById,
    currency,
    createdAt: date,
    splits: splits.map(([userId, amount, settledAmount = '0']) => ({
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
  it('returns the simplified plan, ignoring group settled projections', () => {
    const plan = buildGroupSettlementPlan(
      [
        expense('alex', 'HKD', [
          ['alex', '40'],
          ['bea', '100', '40'],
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
        amountCents: 100_00,
      },
    ]);
  });

  it('simplifies net positions across the group and accepts optional payments', () => {
    const expenses = [
      expense('bea', 'HKD', [
        ['bea', '0'],
        ['alex', '60'],
      ]),
      expense('cy', 'HKD', [
        ['cy', '0'],
        ['bea', '60'],
      ]),
    ];

    expect(buildGroupSettlementPlan(expenses, names)).toEqual([
      {
        debtorId: 'alex',
        debtorName: 'Alex',
        creditorId: 'cy',
        creditorName: 'Cy',
        currency: 'HKD',
        amountCents: 60_00,
      },
    ]);

    expect(
      buildGroupSettlementPlan(expenses, names, [
        { fromUserId: 'alex', toUserId: 'cy', currency: 'HKD', amount: '60' },
      ]),
    ).toEqual([]);
  });

  it('falls back to a readable name for an unknown member', () => {
    const plan = buildGroupSettlementPlan(
      [
        expense('alex', 'HKD', [
          ['alex', '20'],
          ['ghost', '5'],
        ]),
      ],
      names,
    );

    expect(plan[0]?.debtorName).toBe('Unknown member');
  });
});
