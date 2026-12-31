/**
 * Backfill `Group.sharedCurrency` and `Expense.rateToCurrency`.
 *
 * - Every group takes its owner's current home currency (`User.currency`),
 *   falling back to HKD when the owner or currency is missing. Archived and
 *   deleted groups are included.
 * - Every active-rate expense with a null target takes its payer's current home
 *   currency as a best-effort creator-home proxy (`Expense.paidBy` is the payer
 *   at creation in practice; legacy rows cannot recover a changed target).
 *
 * Idempotent: groups already matching and expenses with a target are skipped,
 * so a second run finds nothing.
 *
 * Usage:
 *   pnpm db:backfill-group-currencies --dry-run   print the plan, write nothing
 *   pnpm db:backfill-group-currencies             apply in transactional batches
 */

import 'dotenv/config';

import db from '../lib/db';
import { runGroupCurrencyBackfill } from '../lib/group-currency-backfill';

async function main(): Promise<void> {
  await runGroupCurrencyBackfill(
    {
      listGroups: () =>
        db.group.findMany({
          select: {
            id: true,
            sharedCurrency: true,
            members: {
              select: {
                userId: true,
                role: true,
                joinedAt: true,
                user: { select: { currency: true } },
              },
            },
          },
          orderBy: { id: 'asc' },
        }),
      listExpenseRates: () =>
        db.expense.findMany({
          where: { rate: { not: null }, rateToCurrency: null },
          select: {
            id: true,
            rate: true,
            rateToCurrency: true,
            paidBy: { select: { currency: true } },
          },
          orderBy: { id: 'asc' },
        }),
      applyGroupUpdates: async (updates) => {
        await db.$transaction(
          (tx) =>
            Promise.all(
              updates.map((update) =>
                tx.group.update({
                  where: { id: update.groupId },
                  data: { sharedCurrency: update.currency },
                }),
              ),
            ),
          { timeout: 60_000 },
        );
      },
      applyExpenseUpdates: async (updates) => {
        await db.$transaction(
          (tx) =>
            Promise.all(
              updates.map((update) =>
                tx.expense.update({
                  where: { id: update.expenseId },
                  data: { rateToCurrency: update.currency },
                }),
              ),
            ),
          { timeout: 60_000 },
        );
      },
    },
    { dryRun: process.argv.includes('--dry-run') },
  );
}

main()
  .catch((error) => {
    console.error('Backfill failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.$disconnect();
  });
