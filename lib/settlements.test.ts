import { describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@/lib/generated/prisma/client';

import {
  nextSettledAt,
  pairSettlementSelect,
  rebuildPairAllocations,
  resetPayerSelfSplit,
  settlementPairKey,
  toAllocationPayment,
  toAllocationSplit,
  toCents,
} from './settlements';
import { allocateSettlements } from './settlement-allocation';

describe('settlementPairKey', () => {
  it('builds an unordered pair key', () => {
    expect(settlementPairKey('b', 'a')).toBe('a:b');
  });

  it('returns the same key for either argument order', () => {
    expect(settlementPairKey('tam', 'alex')).toBe(settlementPairKey('alex', 'tam'));
  });
});

describe('toAllocationSplit', () => {
  it('converts a decimal split to integer cents', () => {
    expect(
      toAllocationSplit({
        id: 's1',
        userId: 'alex',
        amount: '100.25',
        settledAmount: '25.25',
        expense: {
          paidById: 'tam',
          currency: 'HKD',
          occurredAt: new Date(2025, 11, 20),
          createdAt: new Date(2026, 0, 1),
          rate: null,
        },
      } as never),
    ).toMatchObject({
      id: 's1',
      debtorId: 'alex',
      creditorId: 'tam',
      amountCents: 10025,
      settledCents: 2525,
      currency: 'HKD',
      occurredAt: new Date(2025, 11, 20),
      createdAt: new Date(2026, 0, 1),
    });
  });

  it('falls back to the creation date when the expense has no occurrence date', () => {
    expect(
      toAllocationSplit({
        id: 's1',
        userId: 'alex',
        amount: '100.00',
        settledAmount: '0.00',
        expense: {
          paidById: 'tam',
          currency: 'HKD',
          occurredAt: null,
          createdAt: new Date(2026, 0, 1),
        },
      } as never),
    ).toMatchObject({
      occurredAt: new Date(2026, 0, 1),
      createdAt: new Date(2026, 0, 1),
    });
  });

  it('converts tenths without floating point drift', () => {
    const split = toAllocationSplit({
      id: 's1',
      userId: 'alex',
      amount: '0.10',
      settledAmount: '0.00',
      expense: {
        paidById: 'tam',
        currency: 'HKD',
        occurredAt: new Date(2026, 0, 1),
        createdAt: new Date(2026, 0, 1),
      },
    } as never);

    expect(split.amountCents).toBe(10);
    expect(split.settledCents).toBe(0);
  });

  it('uses the occurrence date for ledger order, not the creation time', () => {
    const earlyOccurrence = toAllocationSplit({
      id: 's1',
      userId: 'alex',
      amount: '100.00',
      settledAmount: '0.00',
      expense: {
        paidById: 'tam',
        currency: 'HKD',
        occurredAt: new Date(2026, 0, 1),
        createdAt: new Date(2026, 1, 10),
      },
    } as never);
    const lateOccurrence = toAllocationSplit({
      id: 's2',
      userId: 'alex',
      amount: '100.00',
      settledAmount: '0.00',
      expense: {
        paidById: 'tam',
        currency: 'HKD',
        occurredAt: new Date(2026, 1, 5),
        createdAt: new Date(2026, 1, 2),
      },
    } as never);
    const payment = toAllocationPayment({
      id: 'p1',
      fromUserId: 'alex',
      toUserId: 'tam',
      amount: '100.00',
      currency: 'HKD',
      occurredAt: new Date(2026, 1, 3),
      createdAt: new Date(2026, 1, 3),
      pinnedSplitId: null,
    } as never);

    expect(
      allocateSettlements({
        splits: [lateOccurrence, earlyOccurrence],
        payments: [payment],
      }).allocations,
    ).toEqual([{ settlementId: 'p1', splitId: 's1', amountCents: 10000 }]);
  });
});

describe('toAllocationPayment', () => {
  it('converts a decimal settlement to integer cents', () => {
    expect(
      toAllocationPayment({
        id: 'p1',
        fromUserId: 'alex',
        toUserId: 'tam',
        amount: '40.10',
        currency: 'HKD',
        occurredAt: new Date(2026, 1, 2),
        createdAt: new Date(2026, 1, 2, 3),
        pinnedSplitId: null,
      } as never),
    ).toEqual({
      id: 'p1',
      fromId: 'alex',
      toId: 'tam',
      amountCents: 4010,
      currency: 'HKD',
      occurredAt: new Date(2026, 1, 2),
      createdAt: new Date(2026, 1, 2, 3),
      pinnedSplitId: null,
    });
  });

  it('passes the pinned split through to the engine', () => {
    expect(
      toAllocationPayment({
        id: 'p2',
        fromUserId: 'alex',
        toUserId: 'tam',
        amount: '100.00',
        currency: 'HKD',
        occurredAt: new Date(2026, 1, 3),
        createdAt: new Date(2026, 1, 3, 4),
        pinnedSplitId: 's2',
      } as never),
    ).toMatchObject({ pinnedSplitId: 's2' });
  });

  it('clears a pinned split before an older open split', () => {
    const older = toAllocationSplit({
      id: 's1',
      userId: 'alex',
      amount: '100.00',
      settledAmount: '0.00',
      expense: {
        paidById: 'tam',
        currency: 'HKD',
        occurredAt: new Date(2026, 0, 1),
        createdAt: new Date(2026, 0, 1),
      },
    } as never);
    const target = toAllocationSplit({
      id: 's2',
      userId: 'alex',
      amount: '100.00',
      settledAmount: '0.00',
      expense: {
        paidById: 'tam',
        currency: 'HKD',
        occurredAt: new Date(2026, 0, 2),
        createdAt: new Date(2026, 0, 2),
      },
    } as never);
    const payment = toAllocationPayment({
      id: 'p1',
      fromUserId: 'alex',
      toUserId: 'tam',
      amount: '100.00',
      currency: 'HKD',
      occurredAt: new Date(2026, 0, 3),
      createdAt: new Date(2026, 0, 3),
      pinnedSplitId: 's2',
    } as never);

    expect(
      allocateSettlements({ splits: [older, target], payments: [payment] }).allocations,
    ).toEqual([{ settlementId: 'p1', splitId: 's2', amountCents: 10000 }]);
  });
});

describe('pairSettlementSelect', () => {
  it('loads the pin column the rebuild maps into the engine', () => {
    expect(pairSettlementSelect).toMatchObject({ pinnedSplitId: true });
  });

  it('loads the occurrence date the engine orders by', () => {
    expect(pairSettlementSelect).toMatchObject({ occurredAt: true });
  });
});

describe('nextSettledAt', () => {
  const now = new Date(2026, 2, 3);

  it('keeps a partially settled split open', () => {
    expect(nextSettledAt({ current: null, settledCents: 500, amountCents: 1000, now })).toBeNull();
  });

  it('clears settledAt again when payments no longer cover the split', () => {
    expect(
      nextSettledAt({
        current: new Date(2026, 0, 1),
        settledCents: 500,
        amountCents: 1000,
        now,
      }),
    ).toBeNull();
  });

  it('stamps now when a split becomes fully settled', () => {
    expect(nextSettledAt({ current: null, settledCents: 1000, amountCents: 1000, now })).toBe(now);
  });

  it('preserves the original settledAt on a rebuild', () => {
    const original = new Date(2026, 0, 1);
    expect(nextSettledAt({ current: original, settledCents: 1000, amountCents: 1000, now })).toBe(
      original,
    );
  });
});

describe('resetPayerSelfSplit', () => {
  it('releases the self-split allocations before zeroing its projection', async () => {
    const order: string[] = [];
    const tx = {
      expenseSplit: {
        findUnique: vi.fn().mockResolvedValue({ id: 'split-payer' }),
        update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          order.push('update');
          // Projection-only: the payer's natural amount is never rewritten here.
          expect(Object.keys(data).sort()).toEqual(['settledAmount', 'settledAt']);
          expect(toCents(data.settledAmount as never)).toBe(0);
        }),
      },
      settlementAllocation: {
        deleteMany: vi.fn(async () => {
          order.push('delete');
        }),
      },
    } as unknown as Prisma.TransactionClient;

    await resetPayerSelfSplit(tx, 'expense-1', 'payer-1');

    expect(tx.expenseSplit.findUnique).toHaveBeenCalledWith({
      where: { expenseId_userId: { expenseId: 'expense-1', userId: 'payer-1' } },
      select: { id: true },
    });
    expect(tx.settlementAllocation.deleteMany).toHaveBeenCalledWith({
      where: { splitId: 'split-payer' },
    });
    expect(tx.expenseSplit.update).toHaveBeenCalledWith({
      where: { id: 'split-payer' },
      data: { settledAmount: expect.anything(), settledAt: null },
    });
    expect(order).toEqual(['delete', 'update']);
  });

  it('does nothing when the payer has no split', async () => {
    const tx = {
      expenseSplit: {
        findUnique: vi.fn().mockResolvedValue(null),
        update: vi.fn(),
      },
      settlementAllocation: { deleteMany: vi.fn() },
    } as unknown as Prisma.TransactionClient;

    await resetPayerSelfSplit(tx, 'expense-1', 'payer-1');

    expect(tx.settlementAllocation.deleteMany).not.toHaveBeenCalled();
    expect(tx.expenseSplit.update).not.toHaveBeenCalled();
  });
});

describe('rebuildPairAllocations scope', () => {
  it('reads and writes only direct expenses and direct settlements', async () => {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      expenseSplit: {
        findMany: vi.fn().mockResolvedValue([]),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        update: vi.fn().mockResolvedValue({}),
      },
      settlement: { findMany: vi.fn().mockResolvedValue([]) },
      settlementAllocation: {
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        createMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    } as unknown as Prisma.TransactionClient;

    await rebuildPairAllocations(tx, 'a', 'b');

    expect(tx.expenseSplit.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [
            { userId: 'a', expense: { deletedAt: null, groupId: null, paidById: 'b' } },
            { userId: 'b', expense: { deletedAt: null, groupId: null, paidById: 'a' } },
          ],
        }),
      }),
    );
    expect(tx.settlement.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          groupId: null,
          OR: [
            { fromUserId: 'a', toUserId: 'b' },
            { fromUserId: 'b', toUserId: 'a' },
          ],
        }),
      }),
    );
    expect(tx.expenseSplit.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [
            { userId: 'a', expense: { deletedAt: { not: null }, groupId: null, paidById: 'b' } },
            { userId: 'b', expense: { deletedAt: { not: null }, groupId: null, paidById: 'a' } },
          ],
        }),
      }),
    );
  });
});
