import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Action-level coverage for the claim self-share guard.
 *
 * The transaction answers the overlap read the way Prisma would; the merge
 * itself is a spy because `mergeGhostIntoUser` has its own tests. This proves
 * the claim action refuses before any write and still merges when the shares
 * are harmless.
 */
const fake = vi.hoisted(() => {
  const db = {
    $transaction: vi.fn(),
    userClaim: { findFirst: vi.fn(), update: vi.fn() },
    user: { findUnique: vi.fn() },
  };
  return { db };
});

vi.mock('@/lib/db', () => ({ default: fake.db }));
vi.mock('@/lib/auth', () => ({ getCurrentUser: vi.fn() }));
vi.mock('@/lib/claims', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/claims')>();
  return { ...actual, mergeGhostIntoUser: vi.fn() };
});
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('next/headers', () => ({ cookies: vi.fn(), headers: vi.fn() }));

import { claimGhost } from '@/app/(app)/actions';
import { getCurrentUser } from '@/lib/auth';
import { mergeGhostIntoUser } from '@/lib/claims';
import { Prisma } from '@/lib/generated/prisma/client';

const VIEWER = { id: 'user-1', email: 'me@example.com', user_metadata: { name: 'Me' } };
const GHOST = 'ghost-1';
const CLAIM = { id: 'claim-1', ghostId: GHOST };
const dec = (value: string | number) => new Prisma.Decimal(value);

function fd(entries: Record<string, string>): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries(entries)) form.set(key, value);
  return form;
}

function errorOf(result: unknown): string | undefined {
  return (result as { error?: string }).error;
}

function makeTx(options: { expenses?: unknown[]; adders?: unknown[] } = {}) {
  const expenses = options.expenses ?? [];
  return {
    contact: { findMany: vi.fn().mockResolvedValue(options.adders ?? []) },
    userClaim: { update: vi.fn().mockResolvedValue({}) },
    expense: {
      // The guard reads candidates (ids only) first, then the locked shape.
      findMany: vi.fn(async (args: { select?: Record<string, unknown> }) => {
        if (args.select && Object.keys(args.select).length === 1 && args.select.id === true) {
          return expenses.map((expense) => ({ id: (expense as { id: string }).id }));
        }
        return expenses;
      }),
    },
    notice: { createMany: vi.fn().mockResolvedValue({ count: 0 }) },
    $queryRaw: vi.fn(async (_strings: TemplateStringsArray, expenseId: string) => [
      { id: expenseId, deletedAt: null },
    ]),
  };
}

function useTransaction(tx: ReturnType<typeof makeTx>) {
  fake.db.$transaction.mockImplementation(async (fn: (client: unknown) => unknown) => fn(tx));
  return tx;
}

function sharedExpense(
  over: {
    id?: string;
    note?: string | null;
    amount?: string;
    currency?: string;
    paidById?: string;
    ghostAmount?: string;
    ghostSettled?: string;
    targetAmount?: string;
    targetSettled?: string;
  } = {},
) {
  return {
    id: over.id ?? 'expense-1',
    note: over.note === undefined ? 'Dinner' : over.note,
    amount: dec(over.amount ?? '100.00'),
    currency: over.currency ?? 'HKD',
    paidById: over.paidById ?? GHOST,
    splits: [
      {
        id: 'split-ghost',
        userId: GHOST,
        amount: dec(over.ghostAmount ?? '0.00'),
        settledAmount: dec(over.ghostSettled ?? '0.00'),
        allocations: [],
      },
      {
        id: 'split-target',
        userId: VIEWER.id,
        amount: dec(over.targetAmount ?? '0.00'),
        settledAmount: dec(over.targetSettled ?? '0.00'),
        allocations: [],
      },
    ],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getCurrentUser).mockResolvedValue(VIEWER);
  fake.db.userClaim.findFirst.mockResolvedValue(CLAIM);
  fake.db.user.findUnique.mockResolvedValue({ name: 'Me' });
});

describe('claimGhost self-share guard', () => {
  it('refuses when the ghost pays and the target holds a non-zero share', async () => {
    const tx = useTransaction(makeTx({ expenses: [sharedExpense({ targetAmount: '100.00' })] }));

    const result = await claimGhost(undefined, fd({ claimId: CLAIM.id }));
    const error = errorOf(result);

    expect(error).toContain('the expense "Dinner"');
    expect(error).toContain('change the payer or remove the duplicate participant');
    expect(error).toContain('edit the expense first');
    expect(tx.userClaim.update).not.toHaveBeenCalled();
    expect(tx.notice.createMany).not.toHaveBeenCalled();
    expect(mergeGhostIntoUser).not.toHaveBeenCalled();
  });

  it('refuses when the target pays and the ghost holds a settled share', async () => {
    const tx = useTransaction(
      makeTx({
        expenses: [
          sharedExpense({
            paidById: VIEWER.id,
            ghostAmount: '100.00',
            ghostSettled: '100.00',
          }),
        ],
      }),
    );

    const result = await claimGhost(undefined, fd({ claimId: CLAIM.id }));

    expect(errorOf(result)).toContain('the expense "Dinner"');
    expect(tx.userClaim.update).not.toHaveBeenCalled();
    expect(mergeGhostIntoUser).not.toHaveBeenCalled();
  });

  it('reads both overlap shapes through the transaction client', async () => {
    const tx = useTransaction(makeTx());

    await claimGhost(undefined, fd({ claimId: CLAIM.id }));

    expect(tx.expense.findMany).toHaveBeenCalledTimes(2);
    for (const [args] of tx.expense.findMany.mock.calls as [{ where: Record<string, unknown> }][]) {
      expect(args.where).toMatchObject({
        deletedAt: null,
        OR: [
          { paidById: GHOST, splits: { some: { userId: VIEWER.id } } },
          { paidById: VIEWER.id, splits: { some: { userId: GHOST } } },
        ],
      });
    }
    expect(fake.db.$transaction).toHaveBeenCalledWith(expect.any(Function), { timeout: 20_000 });
  });

  it('locks candidate expenses in id order before the conflict read and merge', async () => {
    const tx = useTransaction(
      makeTx({
        expenses: [sharedExpense({ id: 'expense-b' }), sharedExpense({ id: 'expense-a' })],
      }),
    );

    await claimGhost(undefined, fd({ claimId: CLAIM.id }));

    expect(tx.$queryRaw.mock.calls.map((call) => call[1])).toEqual(['expense-a', 'expense-b']);
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.expense.findMany.mock.invocationCallOrder[1],
    );
    expect(tx.$queryRaw.mock.invocationCallOrder.at(-1)).toBeLessThan(
      vi.mocked(mergeGhostIntoUser).mock.invocationCallOrder[0],
    );
  });

  it('still merges a harmless 0.00/0.00 self-share', async () => {
    const tx = useTransaction(makeTx({ expenses: [sharedExpense()] }));

    const result = await claimGhost(undefined, fd({ claimId: CLAIM.id }));

    expect(result).toEqual({});
    expect(tx.userClaim.update).toHaveBeenCalledWith({
      where: { id: CLAIM.id },
      data: { status: 'claimed', resolvedAt: expect.any(Date) },
    });
    expect(mergeGhostIntoUser).toHaveBeenCalledWith(tx, GHOST, VIEWER.id);
  });

  it('still merges when the expenses do not overlap', async () => {
    const tx = useTransaction(makeTx({ expenses: [] }));

    const result = await claimGhost(undefined, fd({ claimId: CLAIM.id }));

    expect(result).toEqual({});
    expect(tx.userClaim.update).toHaveBeenCalled();
    expect(mergeGhostIntoUser).toHaveBeenCalledWith(tx, GHOST, VIEWER.id);
  });

  it('creates the adder notice only after a clean merge', async () => {
    const tx = useTransaction(
      makeTx({ expenses: [sharedExpense()], adders: [{ ownerId: 'adder-1' }] }),
    );

    await claimGhost(undefined, fd({ claimId: CLAIM.id }));

    expect(tx.notice.createMany).toHaveBeenCalledWith({
      data: [
        {
          userId: 'adder-1',
          type: 'friend_joined',
          friendName: 'Me',
          friendId: VIEWER.id,
        },
      ],
    });
  });
});
