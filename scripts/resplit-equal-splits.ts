/**
 * Resplit existing equal-split expenses that were created by the old rounding
 * rule (every leftover cent piled onto the last participant).
 *
 * A split is touched only when it matches the old equal-split shape exactly:
 * every share is `base`, one share holds `base + remainder`, and the shares sum
 * to the expense amount. The corrected amounts put at most one extra cent on
 * each person, starting with the payer, then remaining participants in group
 * join order (or split id order for direct expenses).
 *
 * Each expense is updated under the same lock its edit uses, and every affected
 * pair ledger is rebuilt in the same transaction so settled projections and
 * allocations stay consistent. Group membership is never changed.
 *
 * Idempotent: a second run finds only already-correct rows.
 *
 * Usage:
 *   pnpm db:resplit-equal-splits --dry-run   print planned changes, write nothing
 *   pnpm db:resplit-equal-splits             apply the changes
 */

import 'dotenv/config';

import db from '../lib/db';
import { planEqualSplitRepair } from '../lib/equal-split-repair';
import { lockExpenseForWrite } from '../lib/expense-locks';
import type { Prisma } from '../lib/generated/prisma/client';
import { Prisma as PrismaValue } from '../lib/generated/prisma/browser';
import { lockGroupForWrite } from '../lib/group-locks';
import { affectedPairsForExpense } from '../lib/settlement-pairs';
import { rebuildPairAllocations, toCents } from '../lib/settlements';

const expenseSelect = {
  id: true,
  groupId: true,
  paidById: true,
  amount: true,
  currency: true,
  note: true,
  paidBy: { select: { name: true } },
  splits: {
    select: {
      id: true,
      userId: true,
      amount: true,
      user: { select: { name: true } },
    },
  },
  group: {
    select: {
      name: true,
      members: {
        select: { userId: true },
        orderBy: [{ joinedAt: 'asc' as const }, { userId: 'asc' as const }],
      },
    },
  },
};

type ExpenseRow = Prisma.ExpenseGetPayload<{ select: typeof expenseSelect }>;

function planFor(expense: ExpenseRow) {
  return planEqualSplitRepair({
    paidById: expense.paidById,
    amountCents: toCents(expense.amount),
    splits: expense.splits.map((split) => ({
      id: split.id,
      userId: split.userId,
      amountCents: toCents(split.amount),
    })),
    participantOrder: expense.group?.members.map((member) => member.userId) ?? [],
  });
}

function describe(expense: ExpenseRow, plan: NonNullable<ReturnType<typeof planFor>>): string {
  const users = new Map(expense.splits.map((split) => [split.userId, split.user.name]));
  const nameOf = (userId: string) =>
    userId === expense.paidById ? expense.paidBy.name : (users.get(userId) ?? userId);
  const groupLabel = expense.group ? `group ${expense.group.name}` : 'direct';
  const changes = plan.changes
    .map(
      (change) =>
        `${nameOf(change.userId)} ${(change.fromCents / 100).toFixed(2)} -> ${(
          change.toCents / 100
        ).toFixed(2)}`,
    )
    .join('; ');
  return `${expense.id} ${expense.note ?? '(no note)'} (${expense.amount.toFixed(2)} ${
    expense.currency
  }, ${groupLabel}, paid by ${expense.paidBy.name}): ${changes}`;
}

async function main(): Promise<void> {
  const dryRun = process.argv.includes('--dry-run');

  const expenses = await db.expense.findMany({
    where: {
      deletedAt: null,
      OR: [{ groupId: null }, { group: { deletedAt: null } }],
    },
    select: expenseSelect,
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });

  const planned = expenses.flatMap((expense) => {
    const plan = planFor(expense);
    return plan ? [{ expense, plan }] : [];
  });

  if (dryRun) {
    console.log('Dry run — no rows will be written.');
  }
  console.log(
    `Scanned ${expenses.length} active expense(s); ${planned.length} need a rounding resplit.`,
  );

  let applied = 0;
  let failed = 0;

  for (const { expense, plan } of planned) {
    if (dryRun) {
      console.log(`Would resplit ${describe(expense, plan)}`);
      continue;
    }

    try {
      const result = await db.$transaction(
        async (tx) => {
          if (expense.groupId) {
            const locked = await lockGroupForWrite(tx, expense.groupId);
            if (!locked.ok) return { applied: false as const, reason: 'Group not found.' };
          } else {
            const locked = await lockExpenseForWrite(tx, expense.id);
            if (!locked.ok) return { applied: false as const, reason: 'Expense not found.' };
          }

          // Re-read under the lock: a concurrent edit may have changed the shape,
          // or the expense may have been deleted.
          const fresh = await tx.expense.findFirst({
            where: {
              id: expense.id,
              deletedAt: null,
              OR: [{ groupId: null }, { group: { deletedAt: null } }],
            },
            select: expenseSelect,
          });
          if (!fresh) return { applied: false as const, reason: 'Expense is gone.' };

          const freshPlan = planFor(fresh);
          if (!freshPlan) {
            return { applied: false as const, reason: 'No longer matches an old equal split.' };
          }

          for (const change of freshPlan.changes) {
            await tx.expenseSplit.update({
              where: { id: change.splitId },
              data: { amount: new PrismaValue.Decimal(change.toCents).div(100) },
            });
          }

          for (const [userAId, userBId] of affectedPairsForExpense(fresh)) {
            await rebuildPairAllocations(tx, userAId, userBId);
          }

          return { applied: true as const, plan: freshPlan };
        },
        { timeout: 60_000 },
      );

      if (result.applied) {
        applied += 1;
        console.log(`Resplit ${describe(expense, result.plan)}`);
      } else {
        console.log(`Skipped ${expense.id}: ${result.reason}`);
      }
    } catch (error) {
      failed += 1;
      console.error(
        `FAILED ${expense.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  if (dryRun) {
    return;
  }

  console.log(`Resplit ${applied} expense(s); ${failed} failed.`);
  if (failed > 0) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error('Resplit failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.$disconnect();
  });
