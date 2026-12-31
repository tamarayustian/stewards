import type { Prisma } from '@/lib/generated/prisma/client';

/**
 * Payer, split participant, or current member of the owning group may manage
 * an expense (matching Splitwise's group-member edit/delete rule).
 */
export function expenseManageWhere(userId: string): Prisma.ExpenseWhereInput {
  return {
    OR: [
      { paidById: userId },
      { splits: { some: { userId } } },
      { group: { deletedAt: null, members: { some: { userId } } } },
    ],
  };
}

export async function canManageExpense(
  tx: Prisma.TransactionClient,
  expense: {
    groupId: string | null;
    paidById: string;
    splits: readonly { userId: string }[];
  },
  userId: string,
): Promise<boolean> {
  if (expense.paidById === userId || expense.splits.some((split) => split.userId === userId)) {
    return true;
  }
  if (!expense.groupId) return false;
  const member = await tx.groupMember.findFirst({
    where: { groupId: expense.groupId, userId },
    select: { id: true },
  });
  return member !== null;
}
