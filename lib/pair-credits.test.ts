import { describe, expect, it } from 'vitest';

import { Prisma } from '@/lib/generated/prisma/client';
import type { PairCredit } from './outstanding';
import { groupPairCredits } from './pair-credits';

function credit(partial: Partial<PairCredit> & Pick<PairCredit, 'counterpartyId'>): PairCredit {
  return {
    currency: 'HKD',
    inViewersFavor: true,
    amount: new Prisma.Decimal('10.00'),
    latestAt: new Date('2026-11-01T00:00:00Z'),
    ...partial,
  };
}

describe('groupPairCredits', () => {
  it('returns no groups when there is no credit', () => {
    expect(groupPairCredits([])).toEqual({});
  });

  it('groups multiple credits under one counterparty', () => {
    const groups = groupPairCredits([
      credit({ counterpartyId: 'alex', amount: new Prisma.Decimal('25.00') }),
      credit({ counterpartyId: 'alex', amount: new Prisma.Decimal('10.00') }),
    ]);

    expect(groups).toEqual({
      alex: [
        { currency: 'HKD', amount: 10, inViewersFavor: true },
        { currency: 'HKD', amount: 25, inViewersFavor: true },
      ],
    });
  });

  it('keeps a separate line per currency and direction', () => {
    const groups = groupPairCredits([
      credit({ counterpartyId: 'alex', currency: 'USD', amount: new Prisma.Decimal('10.00') }),
      credit({ counterpartyId: 'alex', currency: 'HKD', amount: new Prisma.Decimal('25.00') }),
      credit({
        counterpartyId: 'alex',
        currency: 'HKD',
        inViewersFavor: false,
        amount: new Prisma.Decimal('6.50'),
      }),
    ]);

    expect(groups.alex).toEqual([
      { currency: 'HKD', amount: 25, inViewersFavor: true },
      { currency: 'HKD', amount: 6.5, inViewersFavor: false },
      { currency: 'USD', amount: 10, inViewersFavor: true },
    ]);
  });

  it('keeps unrelated pairs apart', () => {
    const groups = groupPairCredits([
      credit({ counterpartyId: 'sam', amount: new Prisma.Decimal('4.00') }),
      credit({ counterpartyId: 'alex', amount: new Prisma.Decimal('25.00') }),
    ]);

    expect(Object.keys(groups)).toEqual(['alex', 'sam']);
    expect(groups.alex).toHaveLength(1);
    expect(groups.sam).toHaveLength(1);
  });

  it('orders pairs, currencies and directions deterministically regardless of input order', () => {
    const credits = [
      credit({ counterpartyId: 'sam', currency: 'USD' }),
      credit({ counterpartyId: 'alex', currency: 'USD' }),
      credit({ counterpartyId: 'alex', currency: 'HKD', inViewersFavor: false }),
      credit({ counterpartyId: 'alex', currency: 'HKD', inViewersFavor: true }),
    ];

    const forward = groupPairCredits(credits);
    const reversed = groupPairCredits([...credits].reverse());

    expect(reversed).toEqual(forward);
    expect(Object.keys(forward)).toEqual(['alex', 'sam']);
    expect(forward.alex.map((line) => `${line.currency}:${line.inViewersFavor}`)).toEqual([
      'HKD:true',
      'HKD:false',
      'USD:true',
    ]);
  });

  it('does not mutate the input list', () => {
    const credits = [credit({ counterpartyId: 'sam' }), credit({ counterpartyId: 'alex' })];
    const before = [...credits];

    groupPairCredits(credits);

    expect(credits).toEqual(before);
  });
});
