import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Auto-merge coverage for `ensureUserRow`.
 *
 * The real conflict guard and lock run against a transaction double; only the
 * merge itself is a spy. A conflict must leave auth usable and the ghost in
 * place, while a safe email match still merges.
 */
const fake = vi.hoisted(() => {
  const db = {
    $transaction: vi.fn(),
    user: { findUnique: vi.fn() },
  };
  return { db };
});

vi.mock('@/lib/db', () => ({ default: fake.db }));
vi.mock('@/lib/claims', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/claims')>();
  return { ...actual, mergeGhostIntoUser: vi.fn() };
});

import { mergeGhostIntoUser } from '@/lib/claims';
import { ensureUserRow } from './users';

const USER = {
  id: 'user-1',
  email: 'me@example.com',
  user_metadata: { name: 'Me', phone: '+85291112222', currency: 'HKD' },
};

function sharedExpense(
  over: {
    id?: string;
    paidById?: string;
    ghostAmount?: string;
    targetAmount?: string;
  } = {},
) {
  return {
    id: over.id ?? 'expense-1',
    note: 'Dinner',
    amount: '100.00',
    currency: 'HKD',
    paidById: over.paidById ?? 'ghost-1',
    splits: [
      {
        id: 'split-ghost',
        userId: 'ghost-1',
        amount: over.ghostAmount ?? '0.00',
        settledAmount: '0.00',
        allocations: [],
      },
      {
        id: 'split-target',
        userId: 'user-1',
        amount: over.targetAmount ?? '0.00',
        settledAmount: '0.00',
        allocations: [],
      },
    ],
  };
}

function makeTx(expenses: unknown[] = []) {
  return {
    user: {
      upsert: vi.fn().mockResolvedValue({}),
      update: vi.fn().mockResolvedValue({}),
    },
    userClaim: { createMany: vi.fn().mockResolvedValue({ count: 0 }) },
    expense: {
      findMany: vi.fn(async (args: { select?: Record<string, unknown> }) => {
        if (args.select && Object.keys(args.select).length === 1 && args.select.id === true) {
          return expenses.map((expense) => ({ id: (expense as { id: string }).id }));
        }
        return expenses;
      }),
    },
    $queryRaw: vi.fn(async (_strings: TemplateStringsArray, expenseId: string) => [
      { id: expenseId, deletedAt: null },
    ]),
  };
}

function useTransaction(tx: ReturnType<typeof makeTx>) {
  fake.db.$transaction.mockImplementation(async (fn: (client: unknown) => unknown) => fn(tx));
  return tx;
}

beforeEach(() => {
  vi.clearAllMocks();
  fake.db.user.findUnique.mockResolvedValue({ id: 'ghost-1', email: USER.email });
});

describe('ensureUserRow auto-merge guard', () => {
  it('merges an email-matched ghost when the shares are harmless', async () => {
    const tx = useTransaction(makeTx([sharedExpense()]));

    const result = await ensureUserRow(USER);

    expect(result).toEqual({ merged: true, email: USER.email });
    expect(mergeGhostIntoUser).toHaveBeenCalledWith(tx, 'ghost-1', USER.id);
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: USER.id },
      data: { email: USER.email },
    });
    expect(tx.userClaim.createMany).not.toHaveBeenCalled();
  });

  it('skips the merge and leaves a pending claim when a self-share would result', async () => {
    const tx = useTransaction(
      makeTx([
        sharedExpense({
          paidById: USER.id,
          ghostAmount: '100.00',
        }),
      ]),
    );

    const result = await ensureUserRow(USER);

    expect(result).toEqual({ merged: false, email: USER.email });
    expect(mergeGhostIntoUser).not.toHaveBeenCalled();
    expect(tx.user.update).not.toHaveBeenCalled();
    expect(tx.userClaim.createMany).toHaveBeenCalledWith({
      data: [{ userId: USER.id, ghostId: 'ghost-1' }],
      skipDuplicates: true,
    });
  });

  it('locks the candidate expenses before the conflict read', async () => {
    const tx = useTransaction(makeTx([sharedExpense()]));

    await ensureUserRow(USER);

    expect(tx.$queryRaw.mock.calls.map((call) => call[1])).toEqual(['expense-1']);
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.expense.findMany.mock.invocationCallOrder[1],
    );
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(mergeGhostIntoUser).mock.invocationCallOrder[0],
    );
  });
});
