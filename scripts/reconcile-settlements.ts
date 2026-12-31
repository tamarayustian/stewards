/**
 * Rebuild every pair's ledger projections, then assert the invariants.
 *
 * Reconcile is the only script that rebuilds: the backfill writes its synthetic
 * rows directly and stops, precisely so a rebuild cannot zero legacy settled
 * splits before they are represented as payments. Running this afterwards is what
 * proves the pair allocations and `ExpenseSplit.settledAmount` caches agree with
 * the surviving settlement rows.
 *
 * It never repairs beyond the rebuild itself: on an invariant violation it prints
 * the pair key and the failing invariant, then exits non-zero. Besides the split
 * and payment bounds, it asserts the tie between the two projections — each
 * split's `settledAmount` is exactly the sum of the active allocations pointing
 * at it — and that no allocation crosses currencies.
 *
 * It also refuses to run at all while the backfill has pending candidates: a
 * rebuild would clear the legacy settled state that the backfill exists to
 * preserve, and the backfill could no longer find those splits afterwards.
 *
 * Self-shares (the payer's own split) are the one row a pair rebuild can never
 * visit. They are checked read-only against their projection contract — no
 * cleared amount, no settled date, no allocations — and never repaired: the
 * natural share amount is valid data and is never written by this script.
 */

import 'dotenv/config';

import db from '../lib/db';
import {
  BACKFILL_NOTE,
  allocationScopeViolations,
  allocationViolations,
  backfillBlockerMessage,
  groupSettlementViolations,
  groupSplitViolations,
  ledgerPairs,
  selfShareViolations,
  settlementViolations,
  splitViolations,
} from '../lib/ledger-maintenance';
import { rebuildPairAllocations, settlementPairKey, toCents } from '../lib/settlements';

async function reconcilePair(userAId: string, userBId: string): Promise<string[]> {
  return db.$transaction(
    async (tx) => {
      await rebuildPairAllocations(tx, userAId, userBId);

      const [splitRows, settlementRows] = await Promise.all([
        tx.expenseSplit.findMany({
          where: {
            // Direct expenses only; group expenses live in the group ledger.
            // Every direct expense state is checked: the rebuild also resets the
            // cache of splits on deleted direct expenses.
            OR: [
              { userId: userAId, expense: { paidById: userBId, groupId: null } },
              { userId: userBId, expense: { paidById: userAId, groupId: null } },
            ],
          },
          select: { id: true, amount: true, settledAmount: true, settledAt: true },
        }),
        tx.settlement.findMany({
          where: {
            groupId: null,
            OR: [
              { fromUserId: userAId, toUserId: userBId },
              { fromUserId: userBId, toUserId: userAId },
            ],
          },
          select: {
            id: true,
            amount: true,
            currency: true,
            deletedAt: true,
            allocations: {
              select: {
                splitId: true,
                amount: true,
                split: { select: { expense: { select: { currency: true } } } },
              },
            },
          },
        }),
      ]);

      const violations: string[] = [];

      for (const split of splitRows) {
        violations.push(
          ...splitViolations({
            id: split.id,
            amountCents: toCents(split.amount),
            settledCents: toCents(split.settledAmount),
            settledAt: split.settledAt,
          }),
        );
      }

      for (const settlement of settlementRows) {
        violations.push(
          ...settlementViolations({
            id: settlement.id,
            amountCents: toCents(settlement.amount),
            allocatedCents: settlement.allocations.reduce(
              (sum, allocation) => sum + toCents(allocation.amount),
              0,
            ),
            deleted: settlement.deletedAt !== null,
            allocationCount: settlement.allocations.length,
          }),
        );
      }

      // The projection tie: `settledAmount` is exactly the active allocations
      // pointing at the split, and no allocation crosses currencies.
      violations.push(
        ...allocationViolations(
          splitRows.map((split) => ({ id: split.id, settledCents: toCents(split.settledAmount) })),
          settlementRows.flatMap((settlement) =>
            settlement.allocations.map((allocation) => ({
              settlementId: settlement.id,
              splitId: allocation.splitId,
              amountCents: toCents(allocation.amount),
              settlementCurrency: settlement.currency,
              splitCurrency: allocation.split.expense.currency,
              deleted: settlement.deletedAt !== null,
            })),
          ),
        ),
      );

      return violations;
    },
    { timeout: 60_000 },
  );
}

async function main(): Promise<void> {
  const [splitRows, settlementRows, backfillRows, allocationRows] = await Promise.all([
    db.expenseSplit.findMany({
      select: {
        id: true,
        userId: true,
        amount: true,
        settledAmount: true,
        settledAt: true,
        expense: {
          select: {
            paidById: true,
            currency: true,
            deletedAt: true,
            groupId: true,
            group: { select: { deletedAt: true } },
          },
        },
        // Allocation count only — a self-share's projection check never needs
        // the payment rows behind it.
        _count: { select: { allocations: true } },
      },
    }),
    db.settlement.findMany({
      select: {
        id: true,
        fromUserId: true,
        toUserId: true,
        groupId: true,
        currency: true,
        group: { select: { sharedCurrency: true } },
        pinnedSplitId: true,
        deletedAt: true,
        _count: { select: { allocations: true } },
      },
    }),
    db.settlement.findMany({
      where: { requestId: { startsWith: 'backfill:' }, note: BACKFILL_NOTE },
      select: { requestId: true },
    }),
    db.settlementAllocation.findMany({
      select: {
        id: true,
        settlementId: true,
        splitId: true,
        settlement: { select: { groupId: true } },
        split: { select: { expense: { select: { groupId: true } } } },
      },
    }),
  ]);

  // Guard: never rebuild while a legacy settled split is still waiting for its
  // synthetic payment. The rebuild would clear `settledAt`/`settledAmount` on it,
  // the backfill queries could no longer find it, and this run would report
  // success while destroying the very state it was meant to verify.
  const blocker = backfillBlockerMessage(
    splitRows.map((row) => ({
      id: row.id,
      debtorId: row.userId,
      creditorId: row.expense.paidById,
      amountCents: toCents(row.amount),
      settledCents: toCents(row.settledAmount),
      settledAt: row.settledAt,
      currency: row.expense.currency,
      inactiveExpense: row.expense.deletedAt !== null || row.expense.group?.deletedAt != null,
      groupExpense: row.expense.groupId !== null,
    })),
    new Set(backfillRows.map((row) => row.requestId).filter((id): id is string => id !== null)),
  );

  if (blocker !== null) {
    console.error(blocker);
    process.exitCode = 1;
    return;
  }

  const pairs = ledgerPairs(
    splitRows
      .filter((row) => row.expense.groupId === null)
      .map((row) => ({ debtorId: row.userId, creditorId: row.expense.paidById })),
    settlementRows
      .filter((row) => row.groupId === null)
      .map((row) => ({ fromId: row.fromUserId, toId: row.toUserId })),
  );

  let failures = 0;
  let selfSharesChecked = 0;
  let groupSplitsChecked = 0;
  let groupSettlementsChecked = 0;

  // Group expenses and group settlements are a separate live ledger. Their
  // projection columns must stay clean and group payments never hold allocations.
  for (const row of splitRows) {
    if (row.expense.groupId === null) continue;
    groupSplitsChecked += 1;
    const violations = groupSplitViolations({
      id: row.id,
      settledCents: toCents(row.settledAmount),
      settledAt: row.settledAt,
      allocationCount: row._count.allocations,
    });
    if (violations.length > 0) {
      failures += 1;
      console.error(`FAIL group split ${row.id}`);
      for (const violation of violations) console.error(`  ${violation}`);
    }
  }

  for (const row of settlementRows) {
    if (row.groupId === null) continue;
    groupSettlementsChecked += 1;
    const violations = groupSettlementViolations({
      id: row.id,
      groupId: row.groupId,
      pinnedSplitId: row.pinnedSplitId,
      allocationCount: row._count.allocations,
      currency: row.currency,
      sharedCurrency: row.group?.sharedCurrency,
      deleted: row.deletedAt !== null,
    });
    if (violations.length > 0) {
      failures += 1;
      console.error(`FAIL group settlement ${row.id}`);
      for (const violation of violations) console.error(`  ${violation}`);
    }
  }

  const scopeViolations = allocationScopeViolations(
    allocationRows.map((row) => ({
      id: row.id,
      settlementId: row.settlementId,
      splitId: row.splitId,
      settlementGroupId: row.settlement.groupId,
      splitGroupId: row.split.expense.groupId,
    })),
  );
  for (const violation of scopeViolations) {
    failures += 1;
    console.error(`FAIL allocation ${violation}`);
  }

  // Self-shares stay outside `ledgerPairs` (the self-pair drop) and outside
  // `reconcilePair` (its split selection is opposite-user only), so their
  // projection is checked here, read-only. A valid self-share may hold any
  // natural amount; only the projection is constrained.
  for (const row of splitRows) {
    if (row.userId !== row.expense.paidById) continue;
    selfSharesChecked += 1;

    const violations = selfShareViolations({
      id: row.id,
      amountCents: toCents(row.amount),
      settledCents: toCents(row.settledAmount),
      settledAt: row.settledAt,
      allocationCount: row._count.allocations,
    });
    if (violations.length > 0) {
      failures += 1;
      console.error(`FAIL self-share ${row.id}`);
      for (const violation of violations) console.error(`  ${violation}`);
    }
  }

  for (const [userAId, userBId] of pairs) {
    const key = settlementPairKey(userAId, userBId);
    try {
      const violations = await reconcilePair(userAId, userBId);
      if (violations.length > 0) {
        failures += 1;
        console.error(`FAIL pair ${key}`);
        for (const violation of violations) console.error(`  ${violation}`);
      }
    } catch (error) {
      failures += 1;
      console.error(`FAIL pair ${key}`);
      console.error(`  ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  console.log(
    `Reconciled ${pairs.length} pair(s); checked ${selfSharesChecked} self-share(s), ${groupSplitsChecked} group split(s), ${groupSettlementsChecked} group settlement(s); ${failures} failing.`,
  );

  if (failures > 0) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error('Reconcile failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.$disconnect();
  });
