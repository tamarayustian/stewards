import type { Prisma } from '@/lib/generated/prisma/client';
import { Prisma as PrismaValue } from '@/lib/generated/prisma/browser';
import {
  allocateSettlements,
  type AllocationPayment,
  type AllocationSplit,
} from '@/lib/settlement-allocation';

/**
 * Pair-scoped rebuild of the settlement ledger.
 *
 * Balances are never frozen: an expense or payment can be edited or deleted at
 * any time, then this service recomputes the pair from the surviving records.
 * Allocations and `ExpenseSplit.settledAmount` are projections — rebuildable
 * caches, never user-facing truth.
 *
 * Scope rules:
 * - One call handles one unordered pair, both directions.
 * - It reads and writes rows belonging to that pair; the one wider read is the
 *   split-id lock, which reserves every split owned by either user.
 * - Money crosses the DB boundary as `Decimal(12,2)` and the engine boundary as
 *   integer minor units; the conversion happens exactly once at each edge.
 * - Client-safe by construction: only types come from the server client and the
 *   `Decimal` constructor comes from the browser entry.
 */

export type AllocationSplitSource = {
  id: string;
  /** The debtor (the person whose share this is). */
  userId: string;
  amount: Prisma.Decimal;
  settledAmount: Prisma.Decimal;
  expense: {
    /** The creditor (the person who paid). */
    paidById: string;
    currency: string;
    /** The calendar day the expense happened; null falls back to `createdAt`. */
    occurredAt: Date | null;
    createdAt: Date;
  };
};

export type AllocationPaymentSource = {
  id: string;
  fromUserId: string;
  toUserId: string;
  amount: Prisma.Decimal;
  currency: string;
  occurredAt: Date;
  createdAt: Date;
  /** Optional pin: the split this payment was recorded against. */
  pinnedSplitId: string | null;
};

/** Stable key for an unordered pair of users. */
export function settlementPairKey(a: string, b: string): string {
  return [a, b].sort().join(':');
}

/**
 * Unapplied payment remainder for a pair, keyed by currency.
 *
 * Values are integer minor units (cents), not major units: `4000` means
 * HK$40.00. Wrap in `Decimal` (or divide by 100) before showing money.
 */
export type CreditByCurrency = Map<string, number>;

/**
 * Decimal string / Decimal to integer minor units. `Decimal#mul` is exact, so
 * `0.10` becomes `10` without the `10.000000000000002` drift of `Number(x) * 100`.
 * Numbers are deliberately excluded: callers must pass a Decimal or its string.
 */
export function toCents(value: Prisma.Decimal | string): number {
  return Number(new PrismaValue.Decimal(value).mul(100).toFixed(0));
}

function toMoney(cents: number): Prisma.Decimal {
  return new PrismaValue.Decimal(cents).div(100);
}

export function toAllocationSplit(row: AllocationSplitSource): AllocationSplit {
  return {
    id: row.id,
    debtorId: row.userId,
    creditorId: row.expense.paidById,
    amountCents: toCents(row.amount),
    settledCents: toCents(row.settledAmount),
    currency: row.expense.currency,
    // The expense date is the ledger date; splits carry none of their own. The
    // pre-date rows fall back to creation time, and the engine breaks same-date
    // ties by creation time, then id.
    occurredAt: row.expense.occurredAt ?? row.expense.createdAt,
    createdAt: row.expense.createdAt,
  };
}

export function toAllocationPayment(row: AllocationPaymentSource): AllocationPayment {
  return {
    id: row.id,
    fromId: row.fromUserId,
    toId: row.toUserId,
    amountCents: toCents(row.amount),
    currency: row.currency,
    occurredAt: row.occurredAt,
    createdAt: row.createdAt,
    // The pin lets a "mark this expense paid" payment clear that split first.
    // The engine falls back to oldest-first when the pin is missing or no
    // longer eligible.
    pinnedSplitId: row.pinnedSplitId,
  };
}

/**
 * `settledAt` is set only while a split is fully settled. A rebuild keeps the
 * original timestamp when the split stays settled and clears it otherwise, so a
 * reversed payment reopens the split.
 */
export function nextSettledAt(input: {
  current: Date | null;
  settledCents: number;
  amountCents: number;
  now: Date;
}): Date | null {
  if (input.settledCents < input.amountCents) return null;
  return input.current ?? input.now;
}

// Only direct expenses enter the pair ledger. Group expenses are pooled in
// the group ledger (see lib/group-ledger) and never carry pair projections or
// allocations.
const activeExpenseWhere = {
  deletedAt: null,
  groupId: null,
} satisfies Prisma.ExpenseWhereInput;

const inactiveExpenseWhere = {
  deletedAt: { not: null },
  groupId: null,
} satisfies Prisma.ExpenseWhereInput;

const pairSplitSelect = {
  id: true,
  userId: true,
  amount: true,
  settledAmount: true,
  settledAt: true,
  expense: {
    select: {
      paidById: true,
      currency: true,
      occurredAt: true,
      createdAt: true,
      deletedAt: true,
    },
  },
} satisfies Prisma.ExpenseSplitSelect;

/** Exported for the pin-column regression test; the rebuild is the only writer. */
export const pairSettlementSelect = {
  id: true,
  fromUserId: true,
  toUserId: true,
  amount: true,
  currency: true,
  occurredAt: true,
  createdAt: true,
  deletedAt: true,
  pinnedSplitId: true,
} satisfies Prisma.SettlementSelect;

type PairSplitRow = Prisma.ExpenseSplitGetPayload<{ select: typeof pairSplitSelect }>;
type PairSettlementRow = Prisma.SettlementGetPayload<{ select: typeof pairSettlementSelect }>;

/**
 * The payer's own split is a self-share: `pairSplitSelect` can never match it,
 * so no pair rebuild will clear a projection left on it. When an edit moves the
 * payer, the new payer's old borrower split keeps its `settledAmount`/`settledAt`
 * and allocations unless this runs. Release those allocations and reset the
 * cache so the self-share agrees with the ledger. Run before the pair rebuilds.
 */
export async function resetPayerSelfSplit(
  tx: Prisma.TransactionClient,
  expenseId: string,
  payerId: string,
): Promise<void> {
  const split = await tx.expenseSplit.findUnique({
    where: { expenseId_userId: { expenseId, userId: payerId } },
    select: { id: true },
  });
  if (!split) return;

  await tx.settlementAllocation.deleteMany({ where: { splitId: split.id } });
  await tx.expenseSplit.update({
    where: { id: split.id },
    data: { settledAmount: new PrismaValue.Decimal(0), settledAt: null },
  });
}

/**
 * Rebuild one pair's allocations and settled-amount cache inside the caller's
 * transaction. The caller is responsible for committing; any throw rolls the
 * whole pair back.
 *
 * Returns unapplied payment remainder per currency ("credit in your favor").
 * The values are **integer cents**, not major units — see `CreditByCurrency`.
 */
export async function rebuildPairAllocations(
  tx: Prisma.TransactionClient,
  userAId: string,
  userBId: string,
): Promise<{ creditByCurrency: CreditByCurrency }> {
  // A self-pair cannot hold a payment (no self-payment invariant), so there is
  // nothing to project. Guard before touching rows.
  if (userAId === userBId) return { creditByCurrency: new Map() };

  // Serialise concurrent rebuilds that share either user. Every split row
  // belonging to either user is locked, so a rebuild of (a, b) and one of
  // (a, c) queue behind each other instead of racing. `ORDER BY id` gives all
  // callers the same lock order, which rules out a cycle between them.
  await tx.$queryRaw`
    SELECT id FROM "ExpenseSplit"
    WHERE "userId" IN (${userAId}, ${userBId})
    ORDER BY id
    FOR UPDATE
  `;

  const [splitRows, settlementRows] = (await Promise.all([
    tx.expenseSplit.findMany({
      where: {
        OR: [
          { userId: userAId, expense: { ...activeExpenseWhere, paidById: userBId } },
          { userId: userBId, expense: { ...activeExpenseWhere, paidById: userAId } },
        ],
      },
      select: pairSplitSelect,
    }),
    tx.settlement.findMany({
      where: {
        // Group settlements are face-value group-ledger payments, never pair
        // allocations. Soft-deleted direct settlements are loaded too, so the
        // rebuild can clear the allocations they left behind.
        groupId: null,
        OR: [
          { fromUserId: userAId, toUserId: userBId },
          { fromUserId: userBId, toUserId: userAId },
        ],
      },
      select: pairSettlementSelect,
    }),
  ])) satisfies [PairSplitRow[], PairSettlementRow[]];

  const activeSettlements = settlementRows.filter((row) => row.deletedAt === null);

  const result = allocateSettlements({
    splits: splitRows.map(toAllocationSplit),
    payments: activeSettlements.map(toAllocationPayment),
  });

  // Replace this pair's allocations. Allocations are hard-deleted here and only
  // here; expenses and settlements themselves only soft-delete. The delete set
  // includes soft-deleted settlements so their allocations do not linger.
  await tx.settlementAllocation.deleteMany({
    where: { settlementId: { in: settlementRows.map((row) => row.id) } },
  });

  if (result.allocations.length > 0) {
    await tx.settlementAllocation.createMany({
      data: result.allocations.map(({ settlementId, splitId, amountCents }) => ({
        settlementId,
        splitId,
        amount: toMoney(amountCents),
      })),
    });
  }

  // Splits of a soft-deleted expense (or a deleted group) are excluded from the
  // engine, but this rebuild still cleared the allocations they held. Reset their
  // cache too, so the pair's whole split column agrees with the ledger instead of
  // leaving `settledAmount > 0` next to zero allocations.
  await tx.expenseSplit.updateMany({
    where: {
      OR: [
        { userId: userAId, expense: { ...inactiveExpenseWhere, paidById: userBId } },
        { userId: userBId, expense: { ...inactiveExpenseWhere, paidById: userAId } },
      ],
    },
    data: { settledAmount: new PrismaValue.Decimal(0), settledAt: null },
  });

  const now = new Date();
  for (const split of splitRows) {
    const amountCents = toCents(split.amount);
    // The engine never exceeds outstanding; clamp defensively so the
    // `0 <= settledAmount <= amount` invariant cannot be violated by a bug.
    const settledCents = Math.min(Math.max(result.settledCents.get(split.id) ?? 0, 0), amountCents);

    await tx.expenseSplit.update({
      where: { id: split.id },
      data: {
        settledAmount: toMoney(settledCents),
        settledAt: nextSettledAt({
          current: split.settledAt,
          settledCents,
          amountCents,
          now,
        }),
      },
    });
  }

  // Integer cents per currency; see CreditByCurrency before rendering money.
  return { creditByCurrency: result.creditCents };
}
