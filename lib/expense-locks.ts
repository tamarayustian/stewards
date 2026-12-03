import { Prisma } from '@/lib/generated/prisma/client';

export type LockedExpense = {
  id: string;
  deletedAt: Date | null;
};

export type ExpenseLockResult =
  | { ok: true; expense: LockedExpense }
  | { ok: false; error: 'Expense not found.' };

/**
 * Serializes a direct-expense edit with another edit or delete. Group expenses
 * use `lockGroupForWrite` instead; this is the direct-expense counterpart so a
 * concurrent write cannot change the payer/split set after it was read.
 *
 * The caller re-reads the active shape after this returns and re-checks
 * `deletedAt`, because a soft delete committed before the lock must win.
 */
export async function lockExpenseForWrite(
  tx: Prisma.TransactionClient,
  expenseId: string,
): Promise<ExpenseLockResult> {
  if (!expenseId) return { ok: false, error: 'Expense not found.' };

  const rows = await tx.$queryRaw<LockedExpense[]>`
    SELECT id, "deletedAt"
    FROM "Expense"
    WHERE id = ${expenseId}
    FOR UPDATE
  `;
  const expense = rows[0];

  if (!expense) return { ok: false, error: 'Expense not found.' };
  return { ok: true, expense };
}
