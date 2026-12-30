import { describe, expect, it } from 'vitest';

import { planEqualSplitRepair } from './equal-split-repair';

const split = (id: string, userId: string, amountCents: number) => ({ id, userId, amountCents });

describe('planEqualSplitRepair', () => {
  it('spreads the old piled remainder starting with the payer', () => {
    // 90.26 / 3: old rule gave the last participant 30.10.
    const repair = planEqualSplitRepair({
      paidById: 'angel',
      amountCents: 9026,
      splits: [
        split('s-angel', 'angel', 3010),
        split('s-chelsea', 'chelsea', 3008),
        split('s-tamara', 'tamara', 3008),
      ],
      participantOrder: ['tamara', 'chelsea', 'angel'],
    });

    expect(repair).toEqual({
      changes: [
        { splitId: 's-angel', userId: 'angel', fromCents: 3010, toCents: 3009 },
        { splitId: 's-tamara', userId: 'tamara', fromCents: 3008, toCents: 3009 },
      ],
    });
  });

  it('spreads six leftover cents across the payer and the next five people', () => {
    const splits = [
      split('s-che', 'chelsea', 416),
      split('s-jess', 'jess', 416),
      split('s-cindy', 'cindy', 416),
      split('s-bowen', 'bowen', 416),
      split('s-kieran', 'kieran', 416),
      split('s-tam', 'tam', 416),
      split('s-peter', 'peter', 422),
      split('s-albert', 'albert', 416),
      split('s-iorwen', 'iorwen', 416),
      split('s-alvin', 'alvin', 416),
    ];
    const repair = planEqualSplitRepair({
      paidById: 'kieran',
      amountCents: 4166,
      splits,
      participantOrder: [
        'tam',
        'albert',
        'alvin',
        'bowen',
        'chelsea',
        'iorwen',
        'cindy',
        'jess',
        'kieran',
        'peter',
      ],
    });

    const target = Object.fromEntries(
      [
        'kieran',
        'tam',
        'albert',
        'alvin',
        'bowen',
        'chelsea',
        'iorwen',
        'cindy',
        'jess',
        'peter',
      ].map((userId, index) => [userId, index < 6 ? 417 : 416]),
    );
    const after = Object.fromEntries(
      splits.map((row) => [
        row.userId,
        repair?.changes.find((change) => change.splitId === row.id)?.toCents ?? row.amountCents,
      ]),
    );
    expect(after).toEqual(target);
    expect(repair?.changes).toHaveLength(7);
  });

  it('returns null when the payer already holds a single leftover cent', () => {
    expect(
      planEqualSplitRepair({
        paidById: 'payer',
        amountCents: 1003,
        splits: [split('a', 'other-a', 334), split('b', 'payer', 335), split('c', 'other-b', 334)],
        participantOrder: ['other-a', 'other-b'],
      }),
    ).toBeNull();
  });

  it('moves a single leftover cent from a non-payer to the payer', () => {
    expect(
      planEqualSplitRepair({
        paidById: 'payer',
        amountCents: 4161,
        splits: [
          split('s-payer', 'payer', 416),
          split('s-a', 'a', 416),
          split('s-b', 'b', 416),
          split('s-c', 'c', 416),
          split('s-d', 'd', 416),
          split('s-e', 'e', 416),
          split('s-f', 'f', 416),
          split('s-g', 'g', 416),
          split('s-h', 'h', 416),
          split('s-last', 'last', 417),
        ],
        participantOrder: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'last'],
      })?.changes,
    ).toEqual([
      { splitId: 's-payer', userId: 'payer', fromCents: 416, toCents: 417 },
      { splitId: 's-last', userId: 'last', fromCents: 417, toCents: 416 },
    ]);
  });

  it('ignores an already-correct equal split', () => {
    expect(
      planEqualSplitRepair({
        paidById: 'payer',
        amountCents: 3000,
        splits: [split('a', 'payer', 1000), split('b', 'other', 1000), split('c', 'third', 1000)],
      }),
    ).toBeNull();
  });

  it('ignores custom unequal splits that do not match the old skew shape', () => {
    expect(
      planEqualSplitRepair({
        paidById: 'payer',
        amountCents: 9026,
        splits: [split('a', 'payer', 5000), split('b', 'other', 2500), split('c', 'third', 1526)],
      }),
    ).toBeNull();
  });

  it('ignores splits whose sum does not equal the expense amount', () => {
    expect(
      planEqualSplitRepair({
        paidById: 'payer',
        amountCents: 3001,
        splits: [split('a', 'payer', 1000), split('b', 'other', 1000), split('c', 'third', 1000)],
      }),
    ).toBeNull();
  });

  it('ignores expenses without a payer split', () => {
    expect(
      planEqualSplitRepair({
        paidById: 'payer',
        amountCents: 1001,
        splits: [split('a', 'other', 500), split('b', 'third', 501)],
      }),
    ).toBeNull();
  });

  it('ignores a lone split', () => {
    expect(
      planEqualSplitRepair({
        paidById: 'payer',
        amountCents: 1001,
        splits: [split('a', 'payer', 1001)],
      }),
    ).toBeNull();
  });

  it('orders missing participantOrder entries deterministically by split id', () => {
    expect(
      planEqualSplitRepair({
        paidById: 'payer',
        amountCents: 1001,
        splits: [split('s-b', 'b', 335), split('s-payer', 'payer', 333), split('s-a', 'a', 333)],
      })?.changes,
    ).toEqual([
      { splitId: 's-payer', userId: 'payer', fromCents: 333, toCents: 334 },
      { splitId: 's-a', userId: 'a', fromCents: 333, toCents: 334 },
      { splitId: 's-b', userId: 'b', fromCents: 335, toCents: 333 },
    ]);
  });

  it('is idempotent: applying the changes leaves nothing to repair', () => {
    const original = [
      split('a', 'payer', 3010),
      split('b', 'other', 3008),
      split('c', 'third', 3008),
    ];
    const first = planEqualSplitRepair({
      paidById: 'payer',
      amountCents: 9026,
      splits: original,
      participantOrder: ['other', 'third'],
    })!;
    const updated = original.map((row) => ({
      ...row,
      amountCents:
        first.changes.find((change) => change.splitId === row.id)?.toCents ?? row.amountCents,
    }));

    expect(
      planEqualSplitRepair({
        paidById: 'payer',
        amountCents: 9026,
        splits: updated,
        participantOrder: ['other', 'third'],
      }),
    ).toBeNull();
  });
});
