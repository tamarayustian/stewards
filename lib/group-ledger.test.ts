import { describe, expect, it } from 'vitest';

import {
  buildGroupLedger,
  type GroupLedger,
  type GroupLedgerExpense,
  type GroupLedgerPayment,
} from './group-ledger';

const day = (n: number) => new Date(Date.UTC(2026, 0, n));

function expense(
  paidById: string,
  currency: string,
  splits: [userId: string, amount: string][],
  options: { date?: Date; rate?: string | null } = {},
): GroupLedgerExpense {
  return {
    paidById,
    currency,
    createdAt: options.date ?? day(1),
    rate: options.rate ?? null,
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

const names = new Map([
  ['alex', 'Alex'],
  ['bea', 'Bea'],
  ['cy', 'Cy'],
]);

function positionsByCurrency(ledger: GroupLedger): Record<string, Record<string, number>> {
  return Object.fromEntries(
    [...ledger.positions].map(([currency, positions]) => [currency, Object.fromEntries(positions)]),
  );
}

function expectZeroSum(ledger: GroupLedger): void {
  for (const [currency, positions] of ledger.positions) {
    const sum = [...positions.values()].reduce((total, cents) => total + cents, 0);
    expect(sum, currency).toBe(0);
  }
}

describe('buildGroupLedger', () => {
  it('computes positions and a simplified plan from non-payer shares', () => {
    const ledger = buildGroupLedger({
      expenses: [
        expense('alex', 'HKD', [
          ['alex', '70'],
          ['bea', '100'],
        ]),
        expense('alex', 'HKD', [
          ['alex', '50'],
          ['bea', '30'],
          ['cy', '20'],
        ]),
        expense('bea', 'USD', [
          ['bea', '60'],
          ['alex', '40'],
        ]),
      ],
      names,
    });

    expect(positionsByCurrency(ledger)).toEqual({
      HKD: { alex: 15_000, bea: -13_000, cy: -2_000 },
      USD: { alex: -4_000, bea: 4_000 },
    });
    expectZeroSum(ledger);
    expect(ledger.plan).toEqual([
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

  it('ignores positive payer self-shares', () => {
    const ledger = buildGroupLedger({
      expenses: [
        expense('alex', 'HKD', [
          ['alex', '100'],
          ['bea', '40'],
        ]),
        expense('alex', 'HKD', [['alex', '100']]),
      ],
      names,
    });

    expect(positionsByCurrency(ledger)).toEqual({
      HKD: { alex: 4_000, bea: -4_000 },
    });
    expect(ledger.plan).toEqual([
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

  it('uses recorded non-payer shares so legacy under-summing rows stay balanced', () => {
    const ledger = buildGroupLedger({
      expenses: [
        expense('alex', 'HKD', [
          ['alex', '1'],
          ['bea', '3'],
        ]),
      ],
      names,
    });

    expect(positionsByCurrency(ledger)).toEqual({
      HKD: { alex: 300, bea: -300 },
    });
    expect(ledger.plan).toEqual([
      {
        debtorId: 'bea',
        debtorName: 'Bea',
        creditorId: 'alex',
        creditorName: 'Alex',
        currency: 'HKD',
        amountCents: 300,
      },
    ]);
  });

  it('applies group payments to positions and squares the group once paid', () => {
    const open = buildGroupLedger({
      expenses: [
        expense('alex', 'HKD', [
          ['alex', '0'],
          ['bea', '100'],
        ]),
      ],
      payments: [payment('bea', 'alex', 'HKD', '40')],
      names,
    });

    expect(positionsByCurrency(open)).toEqual({
      HKD: { alex: 6_000, bea: -6_000 },
    });
    expect(open.plan[0]?.amountCents).toBe(6_000);

    const square = buildGroupLedger({
      expenses: [
        expense('alex', 'HKD', [
          ['alex', '0'],
          ['bea', '100'],
        ]),
      ],
      payments: [payment('bea', 'alex', 'HKD', '100')],
      names,
    });

    expect(square.positions.size).toBe(0);
    expect(square.plan).toEqual([]);
    expect(square.rates.get('HKD')).toBeNull();
  });

  it('turns an overpayment into a reversed plan row', () => {
    const ledger = buildGroupLedger({
      expenses: [
        expense('alex', 'HKD', [
          ['alex', '0'],
          ['bea', '100'],
        ]),
      ],
      payments: [payment('bea', 'alex', 'HKD', '150')],
      names,
    });

    expect(positionsByCurrency(ledger)).toEqual({
      HKD: { alex: -5_000, bea: 5_000 },
    });
    expect(ledger.plan).toEqual([
      {
        debtorId: 'alex',
        debtorName: 'Alex',
        creditorId: 'bea',
        creditorName: 'Bea',
        currency: 'HKD',
        amountCents: 50_00,
      },
    ]);
  });

  it('never converts or mixes currencies', () => {
    const ledger = buildGroupLedger({
      expenses: [
        expense('alex', 'HKD', [
          ['alex', '0'],
          ['bea', '10'],
        ]),
        expense('alex', 'JPY', [
          ['alex', '0'],
          ['bea', '200'],
        ]),
      ],
      names,
    });

    expect(ledger.plan.map((row) => [row.currency, row.amountCents])).toEqual([
      ['HKD', 10_00],
      ['JPY', 200_00],
    ]);
    expectZeroSum(ledger);
  });

  it('collapses the tamchelgel example into two transfers', () => {
    const ledger = buildGroupLedger({
      expenses: [
        expense('chelsea', 'HKD', [
          ['chelsea', '0'],
          ['tamara', '1244.51'],
        ]),
        expense('angel', 'HKD', [
          ['angel', '0'],
          ['tamara', '196.00'],
        ]),
      ],
      names: new Map([
        ['tamara', 'Tamara'],
        ['chelsea', 'Chelsea'],
        ['angel', 'Angel'],
      ]),
    });

    expect(positionsByCurrency(ledger)).toEqual({
      HKD: { angel: 19_600, chelsea: 124_451, tamara: -144_051 },
    });
    expectZeroSum(ledger);
    expect(ledger.plan).toEqual([
      {
        debtorId: 'tamara',
        debtorName: 'Tamara',
        creditorId: 'angel',
        creditorName: 'Angel',
        currency: 'HKD',
        amountCents: 196_00,
      },
      {
        debtorId: 'tamara',
        debtorName: 'Tamara',
        creditorId: 'chelsea',
        creditorName: 'Chelsea',
        currency: 'HKD',
        amountCents: 124_451,
      },
    ]);
  });

  it('collapses a payment chain into a single transfer', () => {
    const ledger = buildGroupLedger({
      expenses: [
        expense('b', 'HKD', [
          ['b', '0'],
          ['a', '60'],
        ]),
        expense('c', 'HKD', [
          ['c', '0'],
          ['b', '60'],
        ]),
        expense('d', 'HKD', [
          ['d', '0'],
          ['c', '60'],
        ]),
      ],
      names: new Map([
        ['a', 'Alice'],
        ['b', 'Bob'],
        ['c', 'Carol'],
        ['d', 'Dave'],
      ]),
    });

    expect(positionsByCurrency(ledger)).toEqual({
      HKD: { a: -6_000, d: 6_000 },
    });
    expect(ledger.plan).toEqual([
      {
        debtorId: 'a',
        debtorName: 'Alice',
        creditorId: 'd',
        creditorName: 'Dave',
        currency: 'HKD',
        amountCents: 60_00,
      },
    ]);
  });

  it('breaks equal-amount ties deterministically by name, then id', () => {
    const expenses = [
      expense('c', 'HKD', [
        ['c', '0'],
        ['a', '50'],
      ]),
      expense('d', 'HKD', [
        ['d', '0'],
        ['b', '50'],
      ]),
    ];
    const tieNames = new Map([
      ['a', 'Sam'],
      ['b', 'Sam'],
      ['c', 'Cy'],
      ['d', 'Dee'],
    ]);

    const first = buildGroupLedger({ expenses, names: tieNames });
    const reversed = buildGroupLedger({ expenses: [...expenses].reverse(), names: tieNames });

    expect(first.plan).toEqual([
      {
        debtorId: 'a',
        debtorName: 'Sam',
        creditorId: 'c',
        creditorName: 'Cy',
        currency: 'HKD',
        amountCents: 50_00,
      },
      {
        debtorId: 'b',
        debtorName: 'Sam',
        creditorId: 'd',
        creditorName: 'Dee',
        currency: 'HKD',
        amountCents: 50_00,
      },
    ]);
    expect(reversed.plan).toEqual(first.plan);
    expectZeroSum(first);
  });

  it('falls back to a readable name for an unknown member', () => {
    const ledger = buildGroupLedger({
      expenses: [
        expense('alex', 'HKD', [
          ['alex', '20'],
          ['ghost', '5'],
        ]),
      ],
      names,
    });

    expect(ledger.plan).toEqual([
      {
        debtorId: 'ghost',
        debtorName: 'Unknown member',
        creditorId: 'alex',
        creditorName: 'Alex',
        currency: 'HKD',
        amountCents: 5_00,
      },
    ]);
  });

  it('keeps cents exact without floating-point drift', () => {
    const ledger = buildGroupLedger({
      expenses: [
        expense('alex', 'HKD', [
          ['alex', '0'],
          ['bea', '0.10'],
          ['cy', '0.20'],
        ]),
      ],
      names,
    });

    expect(positionsByCurrency(ledger)).toEqual({
      HKD: { alex: 30, bea: -10, cy: -20 },
    });
    expect(ledger.plan.map((row) => [row.debtorId, row.amountCents])).toEqual([
      ['bea', 10],
      ['cy', 20],
    ]);
  });

  it('picks the latest non-null expense rate per currency', () => {
    const ledger = buildGroupLedger({
      expenses: [
        expense(
          'alex',
          'HKD',
          [
            ['alex', '0'],
            ['bea', '10'],
          ],
          { date: day(1), rate: null },
        ),
        expense(
          'alex',
          'HKD',
          [
            ['alex', '0'],
            ['bea', '10'],
          ],
          { date: day(2), rate: '7.80' },
        ),
        expense(
          'alex',
          'HKD',
          [
            ['alex', '0'],
            ['bea', '10'],
          ],
          { date: day(3), rate: '7.85' },
        ),
        expense(
          'alex',
          'HKD',
          [
            ['alex', '0'],
            ['bea', '10'],
          ],
          { date: day(4), rate: null },
        ),
        expense(
          'alex',
          'USD',
          [
            ['alex', '0'],
            ['bea', '10'],
          ],
          { date: day(5), rate: null },
        ),
      ],
      payments: [payment('bea', 'alex', 'JPY', '10')],
      names,
    });

    expect([...ledger.rates]).toEqual([
      ['HKD', '7.85'],
      ['JPY', null],
      ['USD', null],
    ]);
  });
});
