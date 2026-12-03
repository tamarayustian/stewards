import { describe, expect, it } from 'vitest';

import {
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
