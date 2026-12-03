import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import db from '@/lib/db';
import { summarizePairCredits } from '@/lib/outstanding';
import { affectedPairsForExpenses } from '@/lib/settlement-pairs';
import { rebuildPairAllocations, resetPayerSelfSplit, toCents } from '@/lib/settlements';

/**
 * Real-ledger coverage for participant removal and payer changes.
 *
 * Opt in against the local compose database only:
 *   RUN_LOCAL_DB_TESTS=1 DATABASE_URL=postgresql://postgres:stewards@127.0.0.1:55432/stewards_dev pnpm test
 *
 * The guard also checks the port, so a production URL can never run these.
 */
function localDatabaseEnabled(): boolean {
  if (process.env.RUN_LOCAL_DB_TESTS !== '1') return false;
  try {
    const url = new URL(process.env.DATABASE_URL ?? '');
    return ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && url.port === '55432';
  } catch {
    return false;
  }
}

const RUN = localDatabaseEnabled();

type Fixture = {
  suffix: string;
  groupId: string;
  owner: { id: string };
  users: { id: string; name: string }[];
};

let fixture: Fixture;

async function createExpense(input: {
  amount: string;
  occurredAt: string;
  splits: { userId: string; amount: string }[];
}) {
  const expense = await db.expense.create({
    data: {
      groupId: fixture.groupId,
      paidById: fixture.owner.id,
      amount: input.amount,
      currency: 'HKD',
      occurredAt: new Date(input.occurredAt),
      splits: { create: input.splits },
    },
    include: { splits: true },
  });
  await rebuild([expense]);
  return expense;
}

async function rebuild(expenses: { paidById: string; splits: { userId: string }[] }[]) {
  await db.$transaction(
    async (tx) => {
      for (const [a, b] of affectedPairsForExpenses(expenses)) {
        await rebuildPairAllocations(tx, a, b);
      }
    },
    { timeout: 20_000 },
  );
}

async function recordSettlement(input: {
  fromUserId: string;
  toUserId: string;
  amount: string;
  occurredAt: string;
  pinnedSplitId: string;
}) {
  const settlement = await db.settlement.create({
    data: {
      requestId: `integration-${fixture.suffix}-${randomUUID()}`,
      fromUserId: input.fromUserId,
      toUserId: input.toUserId,
      amount: input.amount,
      currency: 'HKD',
      occurredAt: new Date(input.occurredAt),
      groupId: fixture.groupId,
      pinnedSplitId: input.pinnedSplitId,
      createdById: input.fromUserId,
    },
  });
  await rebuild([
    {
      paidById: input.toUserId,
      splits: [{ userId: input.fromUserId }, { userId: input.toUserId }],
    },
  ]);
  return settlement;
}

/** Mirrors editExpense's write shape: update, upsert, payer reset, delete, rebuild. */
async function applyEdit(input: {
  expenseId: string;
  payerId: string;
  amount: string;
  splits: { userId: string; amount: string }[];
}) {
  await db.$transaction(
    async (tx) => {
      const current = await tx.expense.findFirstOrThrow({
        where: { id: input.expenseId, deletedAt: null },
        select: {
          paidById: true,
          splits: { select: { id: true, userId: true } },
        },
      });

      await tx.expense.update({
        where: { id: input.expenseId },
        data: { paidById: input.payerId, amount: input.amount },
      });
      for (const split of input.splits) {
        await tx.expenseSplit.upsert({
          where: {
            expenseId_userId: { expenseId: input.expenseId, userId: split.userId },
          },
          create: { expenseId: input.expenseId, ...split },
          update: { amount: split.amount },
        });
      }

      if (current.paidById !== input.payerId) {
        await resetPayerSelfSplit(tx, input.expenseId, input.payerId);
      }

      const finalIds = new Set(input.splits.map((split) => split.userId));
      const doomed = current.splits.filter((split) => !finalIds.has(split.userId));
      if (doomed.length > 0) {
        const ids = doomed.map((split) => split.id);
        await tx.settlementAllocation.deleteMany({ where: { splitId: { in: ids } } });
        await tx.expenseSplit.deleteMany({ where: { id: { in: ids } } });
      }

      const pairs = affectedPairsForExpenses([
        current,
        {
          paidById: input.payerId,
          splits: input.splits.map((split) => ({ userId: split.userId })),
        },
      ]);
      for (const [a, b] of pairs) {
        await rebuildPairAllocations(tx, a, b);
      }
    },
    { timeout: 20_000 },
  );
}

async function split(expenseId: string, userId: string) {
  return db.expenseSplit.findUnique({
    where: { expenseId_userId: { expenseId, userId } },
    include: { allocations: true },
  });
}

async function credit(viewerId: string, otherId: string) {
  const settlements = await db.settlement.findMany({
    where: {
      OR: [
        { fromUserId: viewerId, toUserId: otherId },
        { fromUserId: otherId, toUserId: viewerId },
      ],
    },
    include: { allocations: { select: { amount: true } } },
  });
  return summarizePairCredits(viewerId, settlements);
}

describe.skipIf(!RUN)('participant editing against the real ledger', () => {
  beforeEach(async () => {
    const suffix = randomUUID().slice(0, 8);
    const users = await Promise.all(
      ['A', 'B', 'C', 'D', 'E'].map((label) =>
        db.user.create({
          data: {
            name: `${label} ${suffix}`,
            email: `${label.toLowerCase()}-${suffix}@example.test`,
            currency: 'HKD',
          },
        }),
      ),
    );
    const group = await db.group.create({
      data: {
        name: `Participant integration ${suffix}`,
        members: {
          create: users.map((user, index) => ({
            userId: user.id,
            role: index === 0 ? 'owner' : 'member',
          })),
        },
      },
    });
    fixture = {
      suffix,
      groupId: group.id,
      owner: users[0],
      users,
    };
  }, 20_000);

  afterEach(async () => {
    if (!fixture) return;
    const ids = fixture.users.map((user) => user.id);
    const settlements = await db.settlement.findMany({
      where: { OR: [{ fromUserId: { in: ids } }, { toUserId: { in: ids } }] },
      select: { id: true },
    });
    await db.settlementAllocation.deleteMany({
      where: { settlementId: { in: settlements.map((row) => row.id) } },
    });
    await db.settlement.deleteMany({ where: { id: { in: settlements.map((row) => row.id) } } });
    await db.expenseSplit.deleteMany({ where: { expense: { groupId: fixture.groupId } } });
    await db.expense.deleteMany({ where: { groupId: fixture.groupId } });
    await db.groupMember.deleteMany({ where: { groupId: fixture.groupId } });
    await db.group.delete({ where: { id: fixture.groupId } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
  }, 20_000);

  it('keeps a surviving pinned payment and turns a removed settled share into credit', async () => {
    const [a, b, c, d] = fixture.users;
    const expense = await createExpense({
      amount: '60.00',
      occurredAt: '2026-12-01T00:00:00.000Z',
      splits: [
        { userId: a.id, amount: '0.00' },
        { userId: b.id, amount: '20.00' },
        { userId: c.id, amount: '20.00' },
        { userId: d.id, amount: '20.00' },
      ],
    });

    const bSplit = await split(expense.id, b.id);
    const dSplit = await split(expense.id, d.id);
    const bPayment = await recordSettlement({
      fromUserId: b.id,
      toUserId: a.id,
      amount: '20.00',
      occurredAt: '2026-12-02T00:00:00.000Z',
      pinnedSplitId: bSplit!.id,
    });
    await recordSettlement({
      fromUserId: d.id,
      toUserId: a.id,
      amount: '10.00',
      occurredAt: '2026-12-03T00:00:00.000Z',
      pinnedSplitId: dSplit!.id,
    });

    await applyEdit({
      expenseId: expense.id,
      payerId: a.id,
      amount: '60.00',
      splits: [
        { userId: a.id, amount: '0.00' },
        { userId: d.id, amount: '60.00' },
      ],
    });

    expect(await split(expense.id, b.id)).toBeNull();
    expect(await split(expense.id, c.id)).toBeNull();

    const surviving = await split(expense.id, d.id);
    expect(toCents(surviving!.amount)).toBe(6000);
    expect(toCents(surviving!.settledAmount)).toBe(1000);
    expect(surviving!.settledAt).toBeNull();
    expect(surviving!.allocations.map((allocation) => toCents(allocation.amount))).toEqual([1000]);

    expect(await db.settlementAllocation.count({ where: { settlementId: bPayment.id } })).toBe(0);
    expect((await credit(a.id, b.id)).map((row) => toCents(row.amount))).toEqual([2000]);
  });

  it('falls back oldest-first when the pinned surviving split is removed', async () => {
    const [a, , , d, e] = fixture.users;
    const older = await createExpense({
      amount: '10.00',
      occurredAt: '2026-12-01T00:00:00.000Z',
      splits: [
        { userId: a.id, amount: '0.00' },
        { userId: d.id, amount: '10.00' },
      ],
    });
    const newer = await createExpense({
      amount: '20.00',
      occurredAt: '2026-12-02T00:00:00.000Z',
      splits: [
        { userId: a.id, amount: '0.00' },
        { userId: d.id, amount: '10.00' },
        { userId: e.id, amount: '10.00' },
      ],
    });

    const pinned = await split(newer.id, d.id);
    const payment = await recordSettlement({
      fromUserId: d.id,
      toUserId: a.id,
      amount: '15.00',
      occurredAt: '2026-12-03T00:00:00.000Z',
      pinnedSplitId: pinned!.id,
    });

    await applyEdit({
      expenseId: newer.id,
      payerId: a.id,
      amount: '20.00',
      splits: [
        { userId: a.id, amount: '0.00' },
        { userId: e.id, amount: '20.00' },
      ],
    });

    expect(await split(newer.id, d.id)).toBeNull();
    const oldest = await split(older.id, d.id);
    expect(toCents(oldest!.settledAmount)).toBe(1000);
    expect(oldest!.settledAt).not.toBeNull();
    expect(oldest!.allocations.map((allocation) => toCents(allocation.amount))).toEqual([1000]);
    expect((await credit(a.id, d.id)).map((row) => toCents(row.amount))).toEqual([500]);
    expect(await db.settlementAllocation.count({ where: { settlementId: payment.id } })).toBe(1);
  });

  it('preserves a natural payer self-share when the payer changes', async () => {
    const [a, b, c] = fixture.users;
    const expense = await createExpense({
      amount: '30.00',
      occurredAt: '2026-12-01T00:00:00.000Z',
      splits: [
        { userId: a.id, amount: '5.00' },
        { userId: b.id, amount: '10.00' },
        { userId: c.id, amount: '15.00' },
      ],
    });

    const bSplit = await split(expense.id, b.id);
    const payment = await recordSettlement({
      fromUserId: b.id,
      toUserId: a.id,
      amount: '10.00',
      occurredAt: '2026-12-02T00:00:00.000Z',
      pinnedSplitId: bSplit!.id,
    });
    expect(toCents((await split(expense.id, b.id))!.settledAmount)).toBe(1000);

    await applyEdit({
      expenseId: expense.id,
      payerId: b.id,
      amount: '30.00',
      splits: [
        { userId: a.id, amount: '5.00' },
        { userId: b.id, amount: '10.00' },
        { userId: c.id, amount: '15.00' },
      ],
    });

    // The new payer keeps the amount the form submitted and loses only its
    // settled projection.
    const selfShare = await split(expense.id, b.id);
    expect(toCents(selfShare!.amount)).toBe(1000);
    expect(toCents(selfShare!.settledAmount)).toBe(0);
    expect(selfShare!.settledAt).toBeNull();
    expect(selfShare!.allocations).toHaveLength(0);

    // The old payer and the other participant become non-payer shares at the
    // same natural amounts.
    const aShare = await split(expense.id, a.id);
    expect(toCents(aShare!.amount)).toBe(500);
    expect(toCents(aShare!.settledAmount)).toBe(0);
    const cShare = await split(expense.id, c.id);
    expect(toCents(cShare!.amount)).toBe(1500);
    expect(toCents(cShare!.settledAmount)).toBe(0);

    // The B-to-A payment funded B's old borrower share, which no longer exists
    // in that direction, so it becomes pair credit rather than an allocation.
    expect(await db.settlementAllocation.count({ where: { settlementId: payment.id } })).toBe(0);
    const credits = await credit(b.id, a.id);
    expect(credits.map((row) => toCents(row.amount))).toEqual([1000]);
    expect(credits[0]!.inViewersFavor).toBe(true);
  });
});
