import { describe, expect, it } from 'vitest';

import type { GroupCurrencyRate } from './group-currency';
import {
  computeSnapshotMemberCostShares,
  computeMemberCostShares,
  type GroupCostShareExpense,
} from './group-cost-share';
import type {
  GroupPlanShareSnapshot,
  GroupPlanShareSnapshotV1,
  GroupPlanShareSnapshotV2,
} from './group-plan-share';

function expense(currency: string, splits: Record<string, number>): GroupCostShareExpense {
  return {
    currency,
    splits: Object.entries(splits).map(([memberId, amountCents]) => ({ memberId, amountCents })),
  };
}

describe('computeMemberCostShares', () => {
  it('sums each member split amount, including the payer self-share, not the paid total', () => {
    const shares = computeMemberCostShares({
      expenses: [expense('HKD', { alex: 6000, sam: 4000 })],
      memberIds: ['alex', 'sam'],
      sharedCurrency: 'HKD',
      rates: new Map(),
    });

    expect(shares.get('alex')).toEqual({
      memberId: 'alex',
      sharedCents: 6000,
      nativeCents: new Map([['HKD', 6000]]),
      unconvertedCurrencies: [],
    });
    expect(shares.get('sam')).toEqual({
      memberId: 'sam',
      sharedCents: 4000,
      nativeCents: new Map([['HKD', 4000]]),
      unconvertedCurrencies: [],
    });
  });

  it('returns zero for a member with no expenses', () => {
    const shares = computeMemberCostShares({
      expenses: [expense('HKD', { alex: 1000 })],
      memberIds: ['alex', 'lee'],
      sharedCurrency: 'HKD',
      rates: new Map(),
    });

    expect(shares.get('lee')).toEqual({
      memberId: 'lee',
      sharedCents: 0,
      nativeCents: new Map(),
      unconvertedCurrencies: [],
    });
  });

  it('converts a foreign currency to the shared currency with the stored rate, half-up', () => {
    const rates = new Map<string, GroupCurrencyRate>([
      ['CNY', { rate: '1.177', toCurrency: 'HKD' }],
    ]);

    const shares = computeMemberCostShares({
      expenses: [expense('CNY', { alex: 500 })],
      memberIds: ['alex'],
      sharedCurrency: 'HKD',
      rates,
    });

    // 500 * 1.177 = 588.5 -> 589 half-up.
    expect(shares.get('alex')).toEqual({
      memberId: 'alex',
      sharedCents: 589,
      nativeCents: new Map([['CNY', 500]]),
      unconvertedCurrencies: [],
    });
  });

  it('leaves native cents and reports a missing rate instead of assuming 1:1', () => {
    const shares = computeMemberCostShares({
      expenses: [expense('USD', { alex: 1200 })],
      memberIds: ['alex'],
      sharedCurrency: 'HKD',
      rates: new Map(),
    });

    expect(shares.get('alex')).toEqual({
      memberId: 'alex',
      sharedCents: 0,
      nativeCents: new Map([['USD', 1200]]),
      unconvertedCurrencies: ['USD'],
    });
  });

  it('keeps same-currency and converted amounts while reporting unconverted currencies', () => {
    const rates = new Map<string, GroupCurrencyRate>([
      ['CNY', { rate: '1.177', toCurrency: 'HKD' }],
    ]);

    const shares = computeMemberCostShares({
      expenses: [
        expense('HKD', { alex: 900 }),
        expense('CNY', { alex: 500 }),
        expense('USD', { alex: 1200 }),
      ],
      memberIds: ['alex'],
      sharedCurrency: 'HKD',
      rates,
    });

    expect(shares.get('alex')).toEqual({
      memberId: 'alex',
      sharedCents: 900 + 589,
      nativeCents: new Map([
        ['HKD', 900],
        ['CNY', 500],
        ['USD', 1200],
      ]),
      unconvertedCurrencies: ['USD'],
    });
  });

  it('handles multiple members and mixed currencies', () => {
    const rates = new Map<string, GroupCurrencyRate>([
      ['CNY', { rate: '1.177', toCurrency: 'HKD' }],
      ['USD', { rate: '7.8', toCurrency: 'HKD' }],
    ]);

    const shares = computeMemberCostShares({
      expenses: [
        expense('HKD', { alex: 6000, sam: 4000 }),
        expense('CNY', { alex: 500, sam: 1000 }),
        expense('USD', { sam: 200 }),
      ],
      memberIds: ['alex', 'sam', 'lee'],
      sharedCurrency: 'HKD',
      rates,
    });

    expect(shares.get('alex')).toEqual({
      memberId: 'alex',
      sharedCents: 6000 + 589,
      nativeCents: new Map([
        ['HKD', 6000],
        ['CNY', 500],
      ]),
      unconvertedCurrencies: [],
    });
    expect(shares.get('sam')).toEqual({
      memberId: 'sam',
      sharedCents: 4000 + 1177 + 1560,
      nativeCents: new Map([
        ['HKD', 4000],
        ['CNY', 1000],
        ['USD', 200],
      ]),
      unconvertedCurrencies: [],
    });
    expect(shares.get('lee')).toEqual({
      memberId: 'lee',
      sharedCents: 0,
      nativeCents: new Map(),
      unconvertedCurrencies: [],
    });
  });

  it('ignores splits whose member is not in memberIds', () => {
    const shares = computeMemberCostShares({
      expenses: [expense('HKD', { alex: 1000, ghost: 500 })],
      memberIds: ['alex'],
      sharedCurrency: 'HKD',
      rates: new Map(),
    });

    expect([...shares.keys()]).toEqual(['alex']);
  });

  it('treats an invalid or wrong-target rate as missing', () => {
    const rates = new Map<string, GroupCurrencyRate>([
      ['CNY', { rate: '1.177', toCurrency: 'USD' }],
    ]);

    const shares = computeMemberCostShares({
      expenses: [expense('CNY', { alex: 500 })],
      memberIds: ['alex'],
      sharedCurrency: 'HKD',
      rates,
    });

    expect(shares.get('alex')).toEqual({
      memberId: 'alex',
      sharedCents: 0,
      nativeCents: new Map([['CNY', 500]]),
      unconvertedCurrencies: ['CNY'],
    });
  });
});

function snapshotBase() {
  return {
    groupName: 'Trip',
    sharedCurrency: 'HKD',
    sharedAt: '2026-12-31T00:00:00.000Z',
    expiresAt: '2027-01-03T00:00:00.000Z',
    members: [{ name: 'Alex' }, { name: 'Sam' }, { name: 'Lee' }],
    expenses: [
      {
        note: 'Dinner',
        occurredAt: '2026-12-30T00:00:00.000Z',
        currency: 'HKD',
        amountCents: 10000,
        paidByName: 'Alex',
        splits: [
          { name: 'Alex', amountCents: 6000 },
          { name: 'Sam', amountCents: 4000 },
        ],
      },
      {
        note: 'Snacks',
        occurredAt: '2026-12-29T00:00:00.000Z',
        currency: 'CNY',
        amountCents: 1500,
        paidByName: 'Sam',
        splits: [
          { name: 'Alex', amountCents: 500 },
          { name: 'Sam', amountCents: 1000 },
        ],
      },
    ],
    plan: [],
    rates: {
      CNY: { rate: '1.177', toCurrency: 'HKD' },
      HKD: { rate: '1', toCurrency: 'HKD' },
    },
    receiverTotals: [],
    receiverConvertedTotals: [],
  };
}

function snapshotV1(overrides: Partial<GroupPlanShareSnapshotV1> = {}): GroupPlanShareSnapshotV1 {
  return { ...snapshotBase(), version: 1, ...overrides };
}

function snapshotV2(overrides: Partial<GroupPlanShareSnapshotV2> = {}): GroupPlanShareSnapshotV2 {
  return { ...snapshotBase(), version: 2, planView: 'converted', ...overrides };
}

describe('computeSnapshotMemberCostShares', () => {
  it('sums each member split total by display name and converts to the shared currency', () => {
    const shares = computeSnapshotMemberCostShares(snapshotV2());

    expect(shares.get('Alex')).toEqual({
      memberId: 'Alex',
      sharedCents: 6000 + 589,
      nativeCents: new Map([
        ['HKD', 6000],
        ['CNY', 500],
      ]),
      unconvertedCurrencies: [],
    });
    expect(shares.get('Sam')).toEqual({
      memberId: 'Sam',
      sharedCents: 4000 + 1177,
      nativeCents: new Map([
        ['HKD', 4000],
        ['CNY', 1000],
      ]),
      unconvertedCurrencies: [],
    });
    expect(shares.get('Lee')).toEqual({
      memberId: 'Lee',
      sharedCents: 0,
      nativeCents: new Map(),
      unconvertedCurrencies: [],
    });
    expect([...shares.keys()]).toEqual(['Alex', 'Sam', 'Lee']);
  });

  it('supports v1 snapshots', () => {
    const shares = computeSnapshotMemberCostShares(snapshotV1());

    expect(shares.get('Alex')?.sharedCents).toBe(6000 + 589);
    expect(shares.get('Sam')?.sharedCents).toBe(4000 + 1177);
  });

  it('reports missing or wrong-target rates instead of assuming 1:1', () => {
    const snapshot: GroupPlanShareSnapshot = snapshotV2({
      rates: {
        CNY: { rate: '1.177', toCurrency: 'USD' },
        HKD: { rate: '1', toCurrency: 'HKD' },
      },
    });

    const shares = computeSnapshotMemberCostShares(snapshot);

    expect(shares.get('Alex')).toEqual({
      memberId: 'Alex',
      sharedCents: 6000,
      nativeCents: new Map([
        ['HKD', 6000],
        ['CNY', 500],
      ]),
      unconvertedCurrencies: ['CNY'],
    });
    expect(shares.get('Sam')).toEqual({
      memberId: 'Sam',
      sharedCents: 4000,
      nativeCents: new Map([
        ['HKD', 4000],
        ['CNY', 1000],
      ]),
      unconvertedCurrencies: ['CNY'],
    });
  });
});
