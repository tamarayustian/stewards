import { describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@/lib/generated/prisma/client';
import { lockExpenseForWrite } from './expense-locks';

type Row = { id: string; deletedAt: Date | null };

const live: Row = { id: 'expense-1', deletedAt: null };

function transaction(rows: Row[]) {
  const queryRaw = vi.fn().mockResolvedValue(rows);
  const client = { $queryRaw: queryRaw } as unknown as Prisma.TransactionClient;
  return { client, queryRaw };
}

describe('lockExpenseForWrite', () => {
  it('locks and returns a live expense row', async () => {
    const { client, queryRaw } = transaction([live]);

    await expect(lockExpenseForWrite(client, 'expense-1')).resolves.toEqual({
      ok: true,
      expense: live,
    });
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it('returns a soft-deleted row so the caller rejects the write', async () => {
    const deleted = { ...live, deletedAt: new Date('2026-11-01T00:00:00.000Z') };
    const { client } = transaction([deleted]);

    await expect(lockExpenseForWrite(client, 'expense-1')).resolves.toEqual({
      ok: true,
      expense: deleted,
    });
  });

  it('rejects a missing expense', async () => {
    const { client } = transaction([]);

    await expect(lockExpenseForWrite(client, 'expense-1')).resolves.toEqual({
      ok: false,
      error: 'Expense not found.',
    });
  });

  it('rejects a blank expense id without querying', async () => {
    const { client, queryRaw } = transaction([live]);

    await expect(lockExpenseForWrite(client, '')).resolves.toEqual({
      ok: false,
      error: 'Expense not found.',
    });
    expect(queryRaw).not.toHaveBeenCalled();
  });
});
