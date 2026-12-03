import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Auto-merge coverage for `ensureUserRow`.
 *
 * The real self-share planner and lock run against a transaction double; only
 * the merge itself is a spy. A clean non-zero self-share must merge without a
 * pending claim, and a projected self-share is normalized rather than parked for
 * the claim page. A real transaction failure stays fatal so auth sees it.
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
    ghostSettled?: string;
    targetAmount?: string;
    targetSettled?: string;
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
        settledAmount: over.ghostSettled ?? '0.00',
        settledAt: null,
        allocations: [],
      },
      {
        id: 'split-target',
        userId: 'user-1',
        amount: over.targetAmount ?? '0.00',
        settledAmount: over.targetSettled ?? '0.00',
        settledAt: null,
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

describe('ensureUserRow auto-merge normalization', () => {
  it('merges a clean non-zero self-share without a pending claim', async () => {
    const tx = useTransaction(makeTx([sharedExpense({ targetAmount: '100.00' })]));

    const result = await ensureUserRow(USER);

    expect(result).toEqual({ merged: true, email: USER.email });
    expect(mergeGhostIntoUser).toHaveBeenCalledWith(tx, 'ghost-1', USER.id, []);
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: USER.id },
      data: { email: USER.email },
    });
    expect(tx.userClaim.createMany).not.toHaveBeenCalled();
  });

  it('merges a clean non-zero self-share in the other direction', async () => {
    const tx = useTransaction(
      makeTx([sharedExpense({ paidById: USER.id, ghostAmount: '100.00' })]),
    );

    const result = await ensureUserRow(USER);

    expect(result).toEqual({ merged: true, email: USER.email });
    expect(mergeGhostIntoUser).toHaveBeenCalledWith(tx, 'ghost-1', USER.id, []);
    expect(tx.userClaim.createMany).not.toHaveBeenCalled();
  });

  it('passes a projected self-share as a normalization plan, not a pending claim', async () => {
    const tx = useTransaction(
      makeTx([
        sharedExpense({
          paidById: USER.id,
          ghostAmount: '100.00',
          ghostSettled: '100.00',
        }),
      ]),
    );

    const result = await ensureUserRow(USER);

    expect(result).toEqual({ merged: true, email: USER.email });
    expect(mergeGhostIntoUser).toHaveBeenCalledWith(tx, 'ghost-1', USER.id, [
      { expenseId: 'expense-1' },
    ]);
    expect(tx.user.update).toHaveBeenCalled();
    expect(tx.userClaim.createMany).not.toHaveBeenCalled();
  });

  it('locks the candidate expenses before planning and merging', async () => {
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

  it('lets a real transaction failure stay fatal', async () => {
    const tx = useTransaction(makeTx());
    vi.mocked(mergeGhostIntoUser).mockRejectedValueOnce(new Error('merge failed'));

    await expect(ensureUserRow(USER)).rejects.toThrow('merge failed');
    expect(tx.user.update).not.toHaveBeenCalled();
  });
});
