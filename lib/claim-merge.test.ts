import { describe, expect, it } from 'vitest';

import {
  claimMergeConflictMessage,
  findClaimMergeConflicts,
  findClaimSelfShareNormalizations,
  type ClaimMergeExpenseLike,
  type ClaimMergeSplitLike,
} from './claim-merge';

const GHOST = 'ghost-1';
const TARGET = 'user-1';
const OTHER = 'user-2';

function split(over: Partial<ClaimMergeSplitLike> & { userId: string }): ClaimMergeSplitLike {
  return {
    id: `split-${over.userId}`,
    amount: '0.00',
    settledAmount: '0.00',
    settledAt: null,
    allocations: [],
    ...over,
  };
}

function expense(over: Partial<ClaimMergeExpenseLike> = {}): ClaimMergeExpenseLike {
  return {
    id: 'expense-1',
    note: 'Dinner',
    amount: '100.00',
    currency: 'HKD',
    paidById: GHOST,
    splits: [],
    ...over,
  };
}

function conflictsFor(expenses: ClaimMergeExpenseLike[]) {
  return findClaimMergeConflicts({ ghostId: GHOST, targetUserId: TARGET, expenses });
}

describe('findClaimMergeConflicts', () => {
  it('blocks when the ghost pays and the target already holds a non-zero share', () => {
    const conflicts = conflictsFor([
      expense({
        splits: [split({ userId: GHOST }), split({ userId: TARGET, amount: '100.00' })],
      }),
    ]);

    expect(conflicts).toEqual([
      expect.objectContaining({
        expenseId: 'expense-1',
        payerRole: 'ghost',
        splitId: `split-${TARGET}`,
        splitUserId: TARGET,
        splitAmount: '100.00',
        splitSettledAmount: '0.00',
      }),
    ]);
  });

  it('blocks when the target pays and the ghost holds a non-zero share', () => {
    const conflicts = conflictsFor([
      expense({
        paidById: TARGET,
        splits: [split({ userId: TARGET }), split({ userId: GHOST, amount: '100.00' })],
      }),
    ]);

    expect(conflicts).toEqual([
      expect.objectContaining({ payerRole: 'target', splitUserId: GHOST, splitAmount: '100.00' }),
    ]);
  });

  it('blocks a fully settled share', () => {
    const conflicts = conflictsFor([
      expense({
        splits: [
          split({ userId: GHOST }),
          split({ userId: TARGET, amount: '100.00', settledAmount: '100.00' }),
        ],
      }),
    ]);

    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({ splitSettledAmount: '100.00' });
  });

  it('blocks a partially settled share', () => {
    const conflicts = conflictsFor([
      expense({
        paidById: TARGET,
        splits: [
          split({ userId: TARGET }),
          split({ userId: GHOST, amount: '100.00', settledAmount: '25.00' }),
        ],
      }),
    ]);

    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({ splitSettledAmount: '25.00' });
  });

  it('blocks a zero projection that still carries an allocation', () => {
    const conflicts = conflictsFor([
      expense({
        splits: [
          split({ userId: GHOST }),
          split({
            userId: TARGET,
            amount: '0.00',
            settledAmount: '0.00',
            allocations: [{ amount: '10.00' }],
          }),
        ],
      }),
    ]);

    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({ allocationCents: 1000 });
  });

  it('allows a harmless 0.00/0.00 self-share in either direction', () => {
    const conflicts = conflictsFor([
      expense({ splits: [split({ userId: GHOST }), split({ userId: TARGET })] }),
      expense({
        id: 'expense-2',
        paidById: TARGET,
        splits: [split({ userId: TARGET }), split({ userId: GHOST })],
      }),
    ]);

    expect(conflicts).toEqual([]);
  });

  it('ignores expenses without an overlapping share', () => {
    const conflicts = conflictsFor([
      // Ghost pays, but only the ghost has a split.
      expense({ splits: [split({ userId: GHOST })] }),
      // Target pays, but only the target has a split.
      expense({ id: 'expense-2', paidById: TARGET, splits: [split({ userId: TARGET })] }),
      // Someone else pays; both are ordinary participants.
      expense({
        id: 'expense-3',
        paidById: OTHER,
        splits: [
          split({ userId: GHOST, amount: '50.00' }),
          split({ userId: TARGET, amount: '50.00' }),
        ],
      }),
    ]);

    expect(conflicts).toEqual([]);
  });

  it('reports every conflicting expense', () => {
    const conflicts = conflictsFor([
      expense({
        splits: [split({ userId: GHOST }), split({ userId: TARGET, amount: '10.00' })],
      }),
      expense({
        id: 'expense-2',
        paidById: TARGET,
        splits: [split({ userId: TARGET }), split({ userId: GHOST, amount: '20.00' })],
      }),
    ]);

    expect(conflicts.map((conflict) => [conflict.expenseId, conflict.payerRole])).toEqual([
      ['expense-1', 'ghost'],
      ['expense-2', 'target'],
    ]);
  });
});

describe('findClaimSelfShareNormalizations', () => {
  function normalizationsFor(expenses: ClaimMergeExpenseLike[]) {
    return findClaimSelfShareNormalizations({ ghostId: GHOST, targetUserId: TARGET, expenses });
  }

  it('leaves a clean non-zero self-share alone when the ghost pays', () => {
    expect(
      normalizationsFor([
        expense({
          splits: [
            split({ userId: GHOST }),
            split({ userId: TARGET, amount: '50.00', settledAmount: '0.00', settledAt: null }),
          ],
        }),
      ]),
    ).toEqual([]);
  });

  it('leaves a clean non-zero self-share alone when the target pays', () => {
    expect(
      normalizationsFor([
        expense({
          paidById: TARGET,
          splits: [
            split({ userId: TARGET }),
            split({ userId: GHOST, amount: '50.00', settledAmount: '0.00', settledAt: null }),
          ],
        }),
      ]),
    ).toEqual([]);
  });

  it.each(['92.01', '149.86', '165.00', '166.34'])(
    'treats the production self-share amount %s as clean',
    (amount) => {
      expect(
        normalizationsFor([
          expense({
            splits: [split({ userId: GHOST }), split({ userId: TARGET, amount })],
          }),
          expense({
            id: 'expense-2',
            paidById: TARGET,
            splits: [split({ userId: TARGET }), split({ userId: GHOST, amount })],
          }),
        ]),
      ).toEqual([]);
    },
  );

  it('flags a non-zero settled projection on a positive share', () => {
    expect(
      normalizationsFor([
        expense({
          splits: [
            split({ userId: GHOST }),
            split({ userId: TARGET, amount: '100.00', settledAmount: '25.00' }),
          ],
        }),
      ]),
    ).toEqual([{ expenseId: 'expense-1' }]);
  });

  it('flags a non-zero settled projection even when the amount is zero', () => {
    expect(
      normalizationsFor([
        expense({
          paidById: TARGET,
          splits: [
            split({ userId: TARGET }),
            split({ userId: GHOST, amount: '0.00', settledAmount: '0.01' }),
          ],
        }),
      ]),
    ).toEqual([{ expenseId: 'expense-1' }]);
  });

  it('flags a settled timestamp even with a clear projection and no allocations', () => {
    expect(
      normalizationsFor([
        expense({
          splits: [
            split({ userId: GHOST }),
            split({
              userId: TARGET,
              amount: '50.00',
              settledAmount: '0.00',
              settledAt: new Date(2026, 0, 2),
              allocations: [],
            }),
          ],
        }),
      ]),
    ).toEqual([{ expenseId: 'expense-1' }]);
  });

  it('flags an allocation even when both projection fields are clear', () => {
    expect(
      normalizationsFor([
        expense({
          paidById: TARGET,
          splits: [
            split({ userId: TARGET }),
            split({
              userId: GHOST,
              amount: '50.00',
              settledAmount: '0.00',
              settledAt: null,
              allocations: [{ amount: '10.00' }],
            }),
          ],
        }),
      ]),
    ).toEqual([{ expenseId: 'expense-1' }]);
  });

  it('flags a zero-value allocation on an otherwise clean self-share', () => {
    expect(
      normalizationsFor([
        expense({
          splits: [
            split({ userId: GHOST }),
            split({
              userId: TARGET,
              amount: '50.00',
              settledAmount: '0.00',
              settledAt: null,
              allocations: [{ amount: '0.00' }],
            }),
          ],
        }),
      ]),
    ).toEqual([{ expenseId: 'expense-1' }]);
  });

  it('flags allocations that offset to zero', () => {
    expect(
      normalizationsFor([
        expense({
          paidById: TARGET,
          splits: [
            split({ userId: TARGET }),
            split({
              userId: GHOST,
              amount: '50.00',
              settledAmount: '0.00',
              settledAt: null,
              allocations: [{ amount: '10.00' }, { amount: '-10.00' }],
            }),
          ],
        }),
      ]),
    ).toEqual([{ expenseId: 'expense-1' }]);
  });

  it('flags a projected ghost share when the ghost pays and the target share is clean', () => {
    expect(
      normalizationsFor([
        expense({
          splits: [
            split({ userId: GHOST, amount: '20.00', settledAmount: '20.00' }),
            split({ userId: TARGET, amount: '80.00' }),
          ],
        }),
      ]),
    ).toEqual([{ expenseId: 'expense-1' }]);
  });

  it('flags a projected target share when the target pays and the ghost share is clean', () => {
    expect(
      normalizationsFor([
        expense({
          paidById: TARGET,
          splits: [
            split({ userId: TARGET, settledAmount: '5.00' }),
            split({ userId: GHOST, amount: '20.00' }),
          ],
        }),
      ]),
    ).toEqual([{ expenseId: 'expense-1' }]);
  });

  it('flags a ghost-paid expense whose only split is a projected ghost share', () => {
    expect(
      normalizationsFor([
        expense({
          splits: [split({ userId: GHOST, amount: '50.00', settledAmount: '25.00' })],
        }),
      ]),
    ).toEqual([{ expenseId: 'expense-1' }]);
  });

  it('leaves a ghost-only split clean when the ghost pays', () => {
    expect(
      normalizationsFor([expense({ splits: [split({ userId: GHOST, amount: '50.00' })] })]),
    ).toEqual([]);
  });

  it('reports one entry per expense, not one per contributing split', () => {
    expect(
      normalizationsFor([
        expense({
          splits: [
            split({ userId: GHOST, amount: '10.00', settledAmount: '10.00' }),
            split({ userId: TARGET, amount: '90.00', settledAmount: '90.00' }),
          ],
        }),
        expense({
          id: 'expense-2',
          paidById: TARGET,
          splits: [
            split({ userId: TARGET, settledAmount: '5.00' }),
            split({ userId: GHOST, amount: '20.00', settledAmount: '20.00' }),
          ],
        }),
      ]),
    ).toEqual([{ expenseId: 'expense-1' }, { expenseId: 'expense-2' }]);
  });

  it('ignores non-overlapping expenses and ordinary third-party payer expenses', () => {
    expect(
      normalizationsFor([
        // Ghost pays, but only the ghost has a split.
        expense({ splits: [split({ userId: GHOST, amount: '100.00' })] }),
        // Target pays, but only the target has a split.
        expense({
          id: 'expense-2',
          paidById: TARGET,
          splits: [split({ userId: TARGET, amount: '100.00', settledAmount: '100.00' })],
        }),
        // Someone else pays; both are ordinary participants carrying money.
        expense({
          id: 'expense-3',
          paidById: OTHER,
          splits: [
            split({ userId: GHOST, amount: '50.00', settledAmount: '50.00' }),
            split({ userId: TARGET, amount: '50.00', allocations: [{ amount: '50.00' }] }),
          ],
        }),
      ]),
    ).toEqual([]);
  });
});

describe('claimMergeConflictMessage', () => {
  const [conflict] = conflictsFor([
    expense({ splits: [split({ userId: GHOST }), split({ userId: TARGET, amount: '10.00' })] }),
  ]);

  it('names the expense and tells the adder to edit it first', () => {
    expect(claimMergeConflictMessage([conflict])).toBe(
      'Cannot merge this claim yet: the expense "Dinner" would leave you paying a share to yourself. Ask whoever added it to edit the expense first — change the payer or remove the duplicate participant.',
    );
  });

  it('falls back to the amount and currency when the expense has no note', () => {
    const [unnamed] = conflictsFor([
      expense({
        note: null,
        amount: '42.50',
        splits: [split({ userId: GHOST }), split({ userId: TARGET, amount: '10.00' })],
      }),
    ]);

    expect(claimMergeConflictMessage([unnamed])).toContain('an expense of 42.50 HKD');
  });

  it('counts the remaining conflicts', () => {
    const [second] = conflictsFor([
      expense({
        id: 'expense-2',
        splits: [split({ userId: GHOST }), split({ userId: TARGET, amount: '10.00' })],
      }),
    ]);

    expect(claimMergeConflictMessage([conflict, second])).toContain('(and 1 other expense)');
  });

  it('returns an empty message when there is nothing to report', () => {
    expect(claimMergeConflictMessage([])).toBe('');
  });
});
