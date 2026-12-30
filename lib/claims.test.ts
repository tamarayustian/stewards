import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/settlements', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/settlements')>();
  return {
    ...actual,
    resetPayerSelfSplit: vi.fn(actual.resetPayerSelfSplit),
    rebuildPairAllocations: vi.fn(),
  };
});

import type { Prisma } from '@/lib/generated/prisma/client';
import {
  decideRepoints,
  decideSettlementRepoints,
  decideSplitTransfers,
  filterUnclaimed,
  lockAndPlanClaimSelfShareNormalizations,
  matchesIdentity,
  mergeGhostIntoUser,
  mergeSplitTotals,
  normalizeName,
  settlementRepointPairs,
  type GhostIdentity,
} from './claims';
import { rebuildPairAllocations, resetPayerSelfSplit } from '@/lib/settlements';

beforeEach(() => {
  vi.clearAllMocks();
});

const ghost = (over: Partial<GhostIdentity> = {}): GhostIdentity => ({
  id: 'g1',
  email: null,
  name: 'Sarah Lee',
  phone: null,
  ...over,
});

describe('normalizeName', () => {
  it('trims and lowercases', () => {
    expect(normalizeName('  Sarah Lee  ')).toBe('sarah lee');
  });
});

describe('matchesIdentity', () => {
  const sarah = { email: 'sarah@example.com', name: 'Sarah Lee', phone: '+85291112222' };

  it('matches on identical email', () => {
    expect(matchesIdentity(sarah, ghost({ email: 'sarah@example.com' }))).toBe(true);
  });

  it('matches on case-insensitive trimmed name', () => {
    expect(
      matchesIdentity({ ...sarah, email: null, phone: null }, ghost({ name: '  sarah lee ' })),
    ).toBe(true);
  });

  it('matches on identical phone', () => {
    expect(matchesIdentity({ ...sarah, email: null }, ghost({ phone: '+85291112222' }))).toBe(true);
  });

  it('does not match a ghost with no email/name/phone overlap', () => {
    expect(matchesIdentity(sarah, ghost({ email: 'other@example.com', name: 'Lisa Wong' }))).toBe(
      false,
    );
  });

  it('does not match on email when either side is null', () => {
    expect(
      matchesIdentity(
        { ...sarah, email: null },
        ghost({ email: 'sarah@example.com', name: 'Other Person' }),
      ),
    ).toBe(false);
  });
});

describe('filterUnclaimed', () => {
  it('drops ghosts already claimed by this user', () => {
    const ghosts = [ghost({ id: 'g1' }), ghost({ id: 'g2' })];
    expect(filterUnclaimed(ghosts, new Set(['g1'])).map((g) => g.id)).toEqual(['g2']);
  });
});

describe('decideSplitTransfers', () => {
  it('sums a split when the target already has one on the same expense', () => {
    const decisions = decideSplitTransfers(
      [{ id: 'gs1', expenseId: 'e1', amount: '80.00' }],
      [{ expenseId: 'e1', id: 'ts1' }],
    );
    expect(decisions).toEqual([{ kind: 'sum', splitId: 'gs1', expenseId: 'e1', amount: '80.00' }]);
  });

  it('repoints a split when the target has none on that expense', () => {
    const decisions = decideSplitTransfers([{ id: 'gs1', expenseId: 'e1', amount: '80.00' }], []);
    expect(decisions).toEqual([{ kind: 'repoint', splitId: 'gs1' }]);
  });
});

describe('decideRepoints', () => {
  it('drops a row whose key the target already occupies', () => {
    expect(decideRepoints([{ id: 'm1', key: 'grp1' }], new Set(['grp1']))).toEqual([
      { kind: 'drop', id: 'm1' },
    ]);
  });

  it('repoints a row whose key is free', () => {
    expect(decideRepoints([{ id: 'm1', key: 'grp1' }], new Set())).toEqual([
      { kind: 'repoint', id: 'm1' },
    ]);
  });
});

describe('mergeSplitTotals', () => {
  it('sums amount and settled amount across the merged shares', () => {
    const merged = mergeSplitTotals(
      { amountCents: 6000, settledCents: 2000, settledAt: null },
      { amountCents: 4000, settledCents: 4000, settledAt: new Date(2026, 0, 2) },
    );

    expect(merged).toEqual({
      amountCents: 10000,
      settledCents: 6000,
      settledAt: null,
    });
  });

  it('carries settledAt forward when the merged share ends fully settled', () => {
    const paid = new Date(2026, 0, 2);
    const merged = mergeSplitTotals(
      { amountCents: 6000, settledCents: 2000, settledAt: null },
      { amountCents: 4000, settledCents: 4000, settledAt: paid },
    );

    expect(merged.settledCents).toBe(6000);
    // The target's own settledAt wins when both are present.
    expect(
      mergeSplitTotals(
        { amountCents: 6000, settledCents: 6000, settledAt: new Date(2026, 0, 1) },
        { amountCents: 4000, settledCents: 4000, settledAt: paid },
      ).settledAt,
    ).toEqual(new Date(2026, 0, 1));
  });

  it('clears settledAt when the merged share is only part-paid', () => {
    const merged = mergeSplitTotals(
      { amountCents: 6000, settledCents: 0, settledAt: null },
      { amountCents: 4000, settledCents: 1000, settledAt: new Date(2026, 0, 2) },
    );

    expect(merged.settledAt).toBeNull();
  });
});

describe('decideSettlementRepoints', () => {
  it('moves a payment from the ghost to the target on either side', () => {
    expect(
      decideSettlementRepoints(
        [
          { id: 's1', fromUserId: 'ghost', toUserId: 'tam' },
          { id: 's2', fromUserId: 'tam', toUserId: 'ghost' },
        ],
        'ghost',
        'target',
      ),
    ).toEqual([
      { kind: 'repoint', id: 's1', fromUserId: 'target', toUserId: 'tam' },
      { kind: 'repoint', id: 's2', fromUserId: 'tam', toUserId: 'target' },
    ]);
  });

  it('keeps a payment that never named the ghost', () => {
    expect(
      decideSettlementRepoints(
        [{ id: 's1', fromUserId: 'tam', toUserId: 'sam' }],
        'ghost',
        'target',
      ),
    ).toEqual([{ kind: 'keep', id: 's1' }]);
  });

  it('drops a payment that would end up between the target and themself', () => {
    expect(
      decideSettlementRepoints(
        [{ id: 's1', fromUserId: 'ghost', toUserId: 'target' }],
        'ghost',
        'target',
      ),
    ).toEqual([{ kind: 'drop', id: 's1' }]);
  });
});

describe('settlementRepointPairs', () => {
  it('collects the pair each repointed payment lands on, ignoring kept and dropped ones', () => {
    const pairs = settlementRepointPairs([
      { kind: 'repoint', id: 's1', fromUserId: 'target', toUserId: 'tam' },
      { kind: 'keep', id: 's2' },
      { kind: 'drop', id: 's3' },
      { kind: 'repoint', id: 's4', fromUserId: 'sam', toUserId: 'target' },
    ]);

    expect(pairs).toEqual([
      ['target', 'tam'],
      ['sam', 'target'],
    ]);
  });

  it('returns nothing when no payment was repointed', () => {
    expect(settlementRepointPairs([{ kind: 'keep', id: 's1' }])).toEqual([]);
  });

  it('skips group payments: they move the group ledger, not a pair rebuild', () => {
    expect(
      settlementRepointPairs([
        { kind: 'repoint', id: 's1', fromUserId: 'target', toUserId: 'tam' },
        { kind: 'repoint', id: 'g1', fromUserId: 'target', toUserId: 'sam', groupId: 'group-1' },
      ]),
    ).toEqual([['target', 'tam']]);
  });
});

describe('lockAndPlanClaimSelfShareNormalizations', () => {
  const GHOST_ID = 'ghost-1';
  const TARGET_ID = 'user-1';

  function lockedExpense(
    id: string,
    over: { paidById?: string; settledAmount?: string; settledAt?: Date | null } = {},
  ) {
    return {
      id,
      note: null,
      amount: '100.00',
      currency: 'HKD',
      paidById: over.paidById ?? GHOST_ID,
      splits: [
        {
          id: `split-${id}-ghost`,
          userId: GHOST_ID,
          amount: '0.00',
          settledAmount: '0.00',
          settledAt: null,
          allocations: [],
        },
        {
          id: `split-${id}-target`,
          userId: TARGET_ID,
          amount: '100.00',
          settledAmount: over.settledAmount ?? '0.00',
          settledAt: over.settledAt ?? null,
          allocations: [],
        },
      ],
    };
  }

  function plannerTx(candidates: { id: string }[], lockedRows: unknown[]) {
    const findMany = vi.fn().mockResolvedValueOnce(candidates).mockResolvedValueOnce(lockedRows);
    const queryRaw = vi.fn(async (_strings: TemplateStringsArray, expenseId: string) => [
      { id: expenseId, deletedAt: null },
    ]);
    const tx = {
      expense: { findMany },
      $queryRaw: queryRaw,
    } as unknown as Prisma.TransactionClient;
    return { tx, findMany, queryRaw };
  }

  it('discovers ghost-paid expenses even without a target split', async () => {
    const { tx, findMany } = plannerTx([], []);

    await lockAndPlanClaimSelfShareNormalizations(tx, GHOST_ID, TARGET_ID);

    expect(findMany.mock.calls[0][0].where).toEqual({
      deletedAt: null,
      OR: [{ paidById: GHOST_ID }, { paidById: TARGET_ID, splits: { some: { userId: GHOST_ID } } }],
      AND: [{ OR: [{ groupId: null }, { group: { deletedAt: null } }] }],
    });
  });

  it('locks candidate ids in order, then classifies the locked re-read', async () => {
    const { tx, findMany, queryRaw } = plannerTx(
      [{ id: 'expense-b' }, { id: 'expense-a' }],
      // The locked re-read disagrees with the candidates: expense-b is clean and
      // expense-c, never a candidate, carries a timestamp-only projection.
      [lockedExpense('expense-b'), lockedExpense('expense-c', { settledAt: new Date(2026, 0, 2) })],
    );

    const plan = await lockAndPlanClaimSelfShareNormalizations(tx, GHOST_ID, TARGET_ID);

    expect(plan).toEqual([{ expenseId: 'expense-c' }]);
    expect(queryRaw.mock.calls.map((call) => call[1])).toEqual(['expense-a', 'expense-b']);
    expect(queryRaw.mock.invocationCallOrder.at(-1)).toBeLessThan(
      findMany.mock.invocationCallOrder[1],
    );
    expect(findMany.mock.calls[1][0].select.splits.select.settledAt).toBe(true);
  });
});

type MergeExpenseShape = {
  id: string;
  paidById: string;
  splits: { userId: string }[];
};

type MergeSplitRow = {
  id: string;
  expenseId: string;
  userId: string;
  amount: string;
  settledAmount: string;
  settledAt: Date | null;
};

type MergeIdentity = { email: string | null; phone: string | null };

/**
 * Transaction double for `mergeGhostIntoUser`. Reads are keyed by the shape of
 * the call the merge makes so the pre-merge and post-merge expense reads return
 * different snapshots, exactly as the real ledger does around a payer change.
 * `resetPayerSelfSplit` runs for real against this double while the pair rebuild
 * is a spy, so ordering is observable without simulating allocation math.
 */
function mergeTx(options: {
  preMerge: MergeExpenseShape[];
  postMerge?: MergeExpenseShape[];
  ghostSplits?: MergeSplitRow[];
  targetSplits?: MergeSplitRow[];
  survivingSelfSplitId?: string | null;
  settlements?: { id: string; fromUserId: string; toUserId: string }[];
  ghostMemberships?: { id: string; groupId: string; role: string }[];
  targetMemberships?: { id: string; groupId: string; role: string }[];
  identities?: { ghost?: MergeIdentity; target?: MergeIdentity };
}) {
  const updateSplit = vi.fn().mockResolvedValue({});
  const deleteSplit = vi.fn().mockResolvedValue({});
  const deleteAllocations = vi.fn().mockResolvedValue({ count: 0 });
  const updateSettlement = vi.fn().mockResolvedValue({});
  const updateMembership = vi.fn().mockResolvedValue({});
  const deleteMembership = vi.fn().mockResolvedValue({});
  const deleteUser = vi.fn().mockResolvedValue({});
  const updateUser = vi.fn().mockResolvedValue({});
  let memberRead = 0;
  let identityRead = 0;

  const tx = {
    expense: {
      findMany: vi.fn(async (args: { where?: { id?: { in?: string[] } } }) =>
        args.where?.id?.in ? (options.postMerge ?? []) : options.preMerge,
      ),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    expenseSplit: {
      findMany: vi.fn(async (args: { where: { userId: string } }) =>
        args.where.userId === 'ghost' ? (options.ghostSplits ?? []) : (options.targetSplits ?? []),
      ),
      findUnique: vi.fn(async () =>
        options.survivingSelfSplitId ? { id: options.survivingSelfSplitId } : null,
      ),
      update: updateSplit,
      deleteMany: deleteSplit,
    },
    groupMember: {
      findMany: vi.fn(async () =>
        memberRead++ === 0 ? (options.ghostMemberships ?? []) : (options.targetMemberships ?? []),
      ),
      update: updateMembership,
      delete: deleteMembership,
    },
    contact: { findMany: vi.fn().mockResolvedValue([]) },
    settlement: {
      findMany: vi.fn(async () => options.settlements ?? []),
      update: updateSettlement,
    },
    settlementAllocation: { deleteMany: deleteAllocations },
    user: {
      findUnique: vi.fn(async () =>
        identityRead++ === 0
          ? (options.identities?.ghost ?? { email: null, phone: null })
          : (options.identities?.target ?? { email: null, phone: null }),
      ),
      delete: deleteUser,
      update: updateUser,
    },
  } as unknown as Prisma.TransactionClient;

  return {
    tx,
    updateSplit,
    deleteSplit,
    deleteAllocations,
    updateSettlement,
    updateMembership,
    deleteMembership,
    deleteUser,
    updateUser,
  };
}

/** Minimal double for the membership/identity tests: no expenses or splits. */
function membershipTx(
  ghostMemberships: { id: string; groupId: string; role: string }[],
  targetMemberships: { id: string; groupId: string; role: string }[],
  identities: {
    ghost?: { email: string | null; phone: string | null };
    target?: { email: string | null; phone: string | null };
  } = {},
) {
  return mergeTx({
    preMerge: [],
    ghostMemberships,
    targetMemberships,
    identities,
  });
}

describe('mergeGhostIntoUser membership roles', () => {
  const ghostOnly = (role: string) => [{ id: 'gm', groupId: 'grp', role }];
  const targetOnly = (role: string) => [{ id: 'tm', groupId: 'grp', role }];

  it('promotes the surviving member when the ghost was the owner', async () => {
    const { tx, updateMembership, deleteMembership } = membershipTx(
      ghostOnly('owner'),
      targetOnly('member'),
    );

    await mergeGhostIntoUser(tx, 'ghost', 'target', []);

    expect(updateMembership).toHaveBeenCalledWith({
      where: { id: 'tm' },
      data: { role: 'owner' },
    });
    expect(deleteMembership).toHaveBeenCalledWith({ where: { id: 'gm' } });
    expect(updateMembership.mock.invocationCallOrder[0]).toBeLessThan(
      deleteMembership.mock.invocationCallOrder[0],
    );
  });

  it('never demotes a surviving owner when the ghost was a member', async () => {
    const { tx, updateMembership, deleteMembership } = membershipTx(
      ghostOnly('member'),
      targetOnly('owner'),
    );

    await mergeGhostIntoUser(tx, 'ghost', 'target', []);

    expect(updateMembership).not.toHaveBeenCalled();
    expect(deleteMembership).toHaveBeenCalledWith({ where: { id: 'gm' } });
  });

  it('leaves an owner survivor untouched when both sides are owners', async () => {
    const { tx, updateMembership, deleteMembership } = membershipTx(
      ghostOnly('owner'),
      targetOnly('owner'),
    );

    await mergeGhostIntoUser(tx, 'ghost', 'target', []);

    expect(updateMembership).not.toHaveBeenCalled();
    expect(deleteMembership).toHaveBeenCalledWith({ where: { id: 'gm' } });
  });
});

describe('mergeGhostIntoUser identity transfer', () => {
  it('copies the ghost email when the target email is null', async () => {
    const { tx, deleteUser, updateUser } = membershipTx([], [], {
      ghost: { email: 'ghost@example.com', phone: null },
      target: { email: null, phone: null },
    });

    await mergeGhostIntoUser(tx, 'ghost', 'target', []);

    expect(updateUser).toHaveBeenCalledWith({
      where: { id: 'target' },
      data: { email: 'ghost@example.com' },
    });
    expect(deleteUser.mock.invocationCallOrder[0]).toBeLessThan(
      updateUser.mock.invocationCallOrder[0],
    );
  });

  it('does not overwrite a non-null target email', async () => {
    const { tx, updateUser } = membershipTx([], [], {
      ghost: { email: 'ghost@example.com', phone: null },
      target: { email: 'target@example.com', phone: null },
    });

    await mergeGhostIntoUser(tx, 'ghost', 'target', []);

    expect(updateUser).not.toHaveBeenCalled();
  });

  it('copies the ghost phone when the target phone is null', async () => {
    const { tx, updateUser } = membershipTx([], [], {
      ghost: { email: null, phone: '+85291112222' },
      target: { email: null, phone: null },
    });

    await mergeGhostIntoUser(tx, 'ghost', 'target', []);

    expect(updateUser).toHaveBeenCalledWith({
      where: { id: 'target' },
      data: { phone: '+85291112222' },
    });
  });

  it('does not overwrite a non-null target phone', async () => {
    const { tx, updateUser } = membershipTx([], [], {
      ghost: { email: null, phone: '+85291112222' },
      target: { email: null, phone: '+85293334444' },
    });

    await mergeGhostIntoUser(tx, 'ghost', 'target', []);

    expect(updateUser).not.toHaveBeenCalled();
  });

  it('fills both empty target fields in one update', async () => {
    const { tx, updateUser } = membershipTx([], [], {
      ghost: { email: 'ghost@example.com', phone: '+85291112222' },
      target: { email: null, phone: null },
    });

    await mergeGhostIntoUser(tx, 'ghost', 'target', []);

    expect(updateUser).toHaveBeenCalledWith({
      where: { id: 'target' },
      data: { email: 'ghost@example.com', phone: '+85291112222' },
    });
  });
});

describe('mergeGhostIntoUser self-share normalization', () => {
  const ghostPaidShape: MergeExpenseShape = {
    id: 'e1',
    paidById: 'ghost',
    splits: [{ userId: 'ghost' }, { userId: 'target' }],
  };

  it('preserves collided amounts, resets the surviving projection, then rebuilds', async () => {
    const { tx, updateSplit, deleteSplit } = mergeTx({
      preMerge: [ghostPaidShape],
      postMerge: [{ id: 'e1', paidById: 'target', splits: [{ userId: 'target' }] }],
      ghostSplits: [
        {
          id: 'gs1',
          expenseId: 'e1',
          userId: 'ghost',
          amount: '40.00',
          settledAmount: '0.00',
          settledAt: null,
        },
      ],
      targetSplits: [
        {
          id: 'ts1',
          expenseId: 'e1',
          userId: 'target',
          amount: '60.00',
          settledAmount: '0.00',
          settledAt: null,
        },
      ],
      survivingSelfSplitId: 'ts1',
    });

    await mergeGhostIntoUser(tx, 'ghost', 'target', [{ expenseId: 'e1' }]);

    // The collision sums the natural amount; it never replaces it with zero.
    expect(updateSplit.mock.calls[0]).toEqual([
      {
        where: { id: 'ts1' },
        data: {
          amount: expect.objectContaining({}),
          settledAmount: expect.objectContaining({}),
          settledAt: null,
        },
      },
    ]);
    expect(String(updateSplit.mock.calls[0][0].data.amount)).toBe('100');
    expect(deleteSplit).toHaveBeenCalledWith({ where: { id: { in: ['gs1'] } } });

    // The reset clears only the projection on the surviving row.
    const resetUpdate = updateSplit.mock.calls[1][0];
    expect(resetUpdate.where).toEqual({ id: 'ts1' });
    expect(String(resetUpdate.data.settledAmount)).toBe('0');
    expect(resetUpdate.data).not.toHaveProperty('amount');

    expect(vi.mocked(resetPayerSelfSplit).mock.invocationCallOrder[0]).toBeGreaterThan(
      updateSplit.mock.invocationCallOrder[0],
    );
    expect(vi.mocked(resetPayerSelfSplit).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(rebuildPairAllocations).mock.invocationCallOrder[0],
    );
  });

  it('rebuilds the old pair when a ghost-paid target share becomes a self-share', async () => {
    const { tx } = mergeTx({
      preMerge: [ghostPaidShape],
      postMerge: [{ id: 'e1', paidById: 'target', splits: [{ userId: 'target' }] }],
      ghostSplits: [
        {
          id: 'gs1',
          expenseId: 'e1',
          userId: 'ghost',
          amount: '0.00',
          settledAmount: '0.00',
          settledAt: null,
        },
      ],
      targetSplits: [
        {
          id: 'ts1',
          expenseId: 'e1',
          userId: 'target',
          amount: '100.00',
          settledAmount: '0.00',
          settledAt: null,
        },
      ],
    });

    await mergeGhostIntoUser(tx, 'ghost', 'target', []);

    // The (ghost, target) pair no longer exists after the merge, but it was the
    // pair holding the debt before the payer changed.
    expect(rebuildPairAllocations).toHaveBeenCalledWith(tx, 'ghost', 'target');
  });

  it('unions pre-merge, post-merge, and repointed-settlement pairs once each', async () => {
    const { tx } = mergeTx({
      preMerge: [
        {
          id: 'e1',
          paidById: 'ghost',
          splits: [{ userId: 'ghost' }, { userId: 'u2' }, { userId: 'target' }],
        },
      ],
      postMerge: [
        { id: 'e1', paidById: 'target', splits: [{ userId: 'target' }, { userId: 'u2' }] },
      ],
      ghostSplits: [
        {
          id: 'gs1',
          expenseId: 'e1',
          userId: 'ghost',
          amount: '0.00',
          settledAmount: '0.00',
          settledAt: null,
        },
      ],
      targetSplits: [
        {
          id: 'ts1',
          expenseId: 'e1',
          userId: 'target',
          amount: '100.00',
          settledAmount: '0.00',
          settledAt: null,
        },
      ],
      settlements: [{ id: 's1', fromUserId: 'ghost', toUserId: 'u3' }],
    });

    await mergeGhostIntoUser(tx, 'ghost', 'target', []);

    expect(vi.mocked(rebuildPairAllocations).mock.calls.map((call) => call.slice(1))).toEqual([
      ['ghost', 'u2'],
      ['ghost', 'target'],
      ['target', 'u2'],
      ['target', 'u3'],
    ]);
  });

  it('does not reset a clean non-zero self-share when the plan is empty', async () => {
    const { tx, updateSplit } = mergeTx({
      preMerge: [{ id: 'e1', paidById: 'ghost', splits: [{ userId: 'ghost' }] }],
      postMerge: [{ id: 'e1', paidById: 'target', splits: [{ userId: 'target' }] }],
      ghostSplits: [
        {
          id: 'gs1',
          expenseId: 'e1',
          userId: 'ghost',
          amount: '100.00',
          settledAmount: '0.00',
          settledAt: null,
        },
      ],
      targetSplits: [],
    });

    await mergeGhostIntoUser(tx, 'ghost', 'target', []);

    expect(resetPayerSelfSplit).not.toHaveBeenCalled();
    expect(updateSplit).toHaveBeenCalledTimes(1);
    // Repointing keeps the natural amount: only ownership changes.
    expect(updateSplit).toHaveBeenCalledWith({
      where: { id: 'gs1' },
      data: { userId: 'target' },
    });
    expect(updateSplit.mock.calls[0][0].data).not.toHaveProperty('amount');
  });

  it('resets each planned expense once', async () => {
    const { tx } = mergeTx({
      preMerge: [{ id: 'e1', paidById: 'ghost', splits: [{ userId: 'ghost' }] }],
      postMerge: [{ id: 'e1', paidById: 'target', splits: [{ userId: 'target' }] }],
      ghostSplits: [
        {
          id: 'gs1',
          expenseId: 'e1',
          userId: 'ghost',
          amount: '100.00',
          settledAmount: '25.00',
          settledAt: null,
        },
      ],
      targetSplits: [],
      survivingSelfSplitId: 'gs1',
    });

    await mergeGhostIntoUser(tx, 'ghost', 'target', [{ expenseId: 'e1' }, { expenseId: 'e1' }]);

    expect(resetPayerSelfSplit).toHaveBeenCalledTimes(1);
  });

  it('soft-deletes a self-payment and clears its allocations from the self-share', async () => {
    const { tx, deleteAllocations, updateSettlement } = mergeTx({
      preMerge: [ghostPaidShape],
      postMerge: [{ id: 'e1', paidById: 'target', splits: [{ userId: 'target' }] }],
      ghostSplits: [
        {
          id: 'gs1',
          expenseId: 'e1',
          userId: 'ghost',
          amount: '0.00',
          settledAmount: '0.00',
          settledAt: null,
        },
      ],
      targetSplits: [
        {
          id: 'ts1',
          expenseId: 'e1',
          userId: 'target',
          amount: '100.00',
          settledAmount: '100.00',
          settledAt: new Date(2026, 0, 2),
        },
      ],
      survivingSelfSplitId: 'ts1',
      settlements: [{ id: 's1', fromUserId: 'ghost', toUserId: 'target' }],
    });

    await mergeGhostIntoUser(tx, 'ghost', 'target', [{ expenseId: 'e1' }]);

    expect(updateSettlement).toHaveBeenCalledWith({
      where: { id: 's1' },
      data: { deletedAt: expect.any(Date) },
    });
    expect(deleteAllocations).toHaveBeenCalledWith({ where: { settlementId: 's1' } });
    // The reset released the surviving split's allocations as well, so none
    // remain attached to the new self-share.
    expect(deleteAllocations).toHaveBeenCalledWith({ where: { splitId: 'ts1' } });
  });
});
