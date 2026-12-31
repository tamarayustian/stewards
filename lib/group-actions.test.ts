import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Action-level authorization and member-retention coverage for the group trust
 * boundary.
 *
 * `app/(app)/actions.ts` is a server-action module, so everything it touches at
 * import time (auth, the database, Next request APIs) is faked here. The
 * transaction fake answers the group lock (`$queryRaw`) and the member lookup
 * the same way Prisma would, which lets each action run its real gate and
 * return path.
 *
 * Settlement actions never read `role`; these tests drive their real write
 * paths against a transaction double and only mock `rebuildPairAllocations`
 * (the ledger rebuild has its own unit tests). This proves a plain member can
 * settle, not PostgreSQL behaviour.
 */
const fake = vi.hoisted(() => {
  const db = {
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    group: { create: vi.fn(), update: vi.fn(), findFirst: vi.fn(), findMany: vi.fn() },
    user: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn() },
    contact: { findMany: vi.fn(), findUnique: vi.fn(), upsert: vi.fn() },
    expense: { findFirst: vi.fn() },
    expenseSplit: { findFirst: vi.fn() },
    settlement: { findFirst: vi.fn(), findUnique: vi.fn() },
    groupPlanShare: { findFirst: vi.fn(), update: vi.fn(), findMany: vi.fn() },
  };
  return { db };
});

vi.mock('@/lib/db', () => ({ default: fake.db }));
vi.mock('@/lib/auth', () => ({ getCurrentUser: vi.fn() }));
vi.mock('@/lib/invites', () => ({ resolveInvitesForEmail: vi.fn() }));
vi.mock('@/lib/rates-server', () => ({ fetchExchangeRateServer: vi.fn() }));
vi.mock('@/lib/settlements', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/settlements')>();
  return { ...actual, rebuildPairAllocations: vi.fn(), resetPayerSelfSplit: vi.fn() };
});
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('next/headers', () => ({ cookies: vi.fn(), headers: vi.fn() }));

import { getCurrentUser } from '@/lib/auth';
import { Prisma } from '@/lib/generated/prisma/client';
import { fetchExchangeRateServer } from '@/lib/rates-server';
import { rebuildPairAllocations, resetPayerSelfSplit } from '@/lib/settlements';
import {
  addContactToGroup,
  addExistingContact,
  archiveGroup,
  cancelInvite,
  createExpense,
  createGroup,
  deleteExpense,
  deleteGroup,
  deleteSettlement,
  editExpense,
  editSettlement,
  findPerson,
  inviteToGroup,
  recordSettlement,
  renameGroup,
  revokeGroupPlanShare,
  settleAll,
  settleExpense,
  settleGroupTransfer,
  shareGroupPlan,
  transferGroupOwnership,
  unarchiveGroup,
  unsettleExpense,
  updateGroupSharedCurrency,
} from '@/app/(app)/actions';

const GROUP = 'group-1';
const VIEWER = { id: 'user-1', email: 'owner@example.com', user_metadata: { name: 'Owner' } };
const PAYER = 'user-2';
const dec = (value: string | number) => new Prisma.Decimal(value);

type Tx = {
  $queryRaw: ReturnType<typeof vi.fn>;
  group: { findFirst: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn> };
  groupMember: {
    findFirst: ReturnType<typeof vi.fn>;
    findMany: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
  };
  expense: {
    findMany: ReturnType<typeof vi.fn>;
    findFirst: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
  expenseSplit: {
    findUnique: ReturnType<typeof vi.fn>;
    findMany: ReturnType<typeof vi.fn>;
    upsert: ReturnType<typeof vi.fn>;
    deleteMany: ReturnType<typeof vi.fn>;
  };
  settlement: {
    create: ReturnType<typeof vi.fn>;
    findMany: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    count: ReturnType<typeof vi.fn>;
  };
  settlementAllocation: {
    findMany: ReturnType<typeof vi.fn>;
    deleteMany: ReturnType<typeof vi.fn>;
  };
  ledgerEvent: { create: ReturnType<typeof vi.fn> };
  user: { findMany: ReturnType<typeof vi.fn> };
  contact: { findMany: ReturnType<typeof vi.fn>; findFirst: ReturnType<typeof vi.fn> };
  groupInvite: {
    findFirst: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    deleteMany: ReturnType<typeof vi.fn>;
  };
  groupPlanShare: {
    create: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
    findFirst: ReturnType<typeof vi.fn>;
    findMany: ReturnType<typeof vi.fn>;
  };
};

function settlementRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'settlement-1',
    amount: dec(10),
    currency: 'HKD',
    occurredAt: new Date('2026-01-15T00:00:00.000Z'),
    note: null as string | null,
    fromUserId: VIEWER.id,
    toUserId: PAYER,
    pinnedSplitId: null as string | null,
    groupId: null as string | null,
    deletedAt: null as Date | null,
    ...overrides,
  };
}

function ledgerGroup(
  overrides: {
    expenses?: unknown[];
    settlements?: unknown[];
    members?: { userId: string; user: { name: string } }[];
    sharedCurrency?: string;
    archivedAt?: Date | null;
  } = {},
) {
  return {
    id: GROUP,
    name: 'Trip',
    sharedCurrency: overrides.sharedCurrency ?? 'HKD',
    archivedAt: overrides.archivedAt ?? null,
    members: overrides.members ?? [
      { userId: VIEWER.id, user: { name: 'Owner' } },
      { userId: PAYER, user: { name: 'Partner' } },
    ],
    expenses: overrides.expenses ?? [],
    settlements: overrides.settlements ?? [],
  };
}

function ledgerExpense(
  paidById: string,
  splits: { userId: string; amount: ReturnType<typeof dec> }[],
  amount = splits.reduce((sum, split) => sum.plus(split.amount), dec(0)),
) {
  return {
    amount,
    currency: 'HKD',
    rate: null,
    rateToCurrency: null,
    note: null,
    occurredAt: null,
    paidById,
    createdAt: new Date('2026-01-15T00:00:00.000Z'),
    splits,
  };
}

function makeTx(options: {
  role: string | null;
  archived?: boolean;
  membershipLookups?: unknown[];
}): Tx {
  const membershipLookups =
    options.membershipLookups ??
    (options.role === null ? [null] : [{ id: 'membership-1', role: options.role }]);
  let lookup = 0;

  return {
    $queryRaw: vi.fn().mockResolvedValue([
      {
        id: GROUP,
        archivedAt: options.archived ? new Date('2026-11-01T00:00:00.000Z') : null,
        deletedAt: null,
      },
    ]),
    group: {
      findFirst: vi.fn().mockResolvedValue(null),
      update: vi.fn().mockResolvedValue({}),
    },
    groupMember: {
      findFirst: vi.fn(async () => membershipLookups[lookup++] ?? null),
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({}),
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    expense: {
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: 'expense-1', paidById: 'user-1', splits: [] }),
      update: vi.fn().mockResolvedValue({}),
    },
    expenseSplit: {
      findUnique: vi.fn().mockResolvedValue({
        amount: dec(10),
        settledAmount: dec(0),
        expense: { paidById: PAYER },
      }),
      findMany: vi.fn().mockResolvedValue([]),
      upsert: vi.fn().mockResolvedValue({}),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    settlement: {
      create: vi.fn().mockResolvedValue(settlementRow()),
      findMany: vi.fn().mockResolvedValue([]),
      update: vi.fn().mockResolvedValue(settlementRow({ deletedAt: new Date() })),
      count: vi.fn().mockResolvedValue(0),
    },
    settlementAllocation: {
      findMany: vi.fn().mockResolvedValue([]),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    ledgerEvent: { create: vi.fn().mockResolvedValue({}) },
    user: { findMany: vi.fn().mockResolvedValue([]) },
    contact: {
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn().mockResolvedValue(null),
    },
    groupInvite: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({}),
      update: vi.fn().mockResolvedValue({}),
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    groupPlanShare: {
      create: vi.fn().mockResolvedValue({ id: 'share-1' }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
    },
  };
}

function useTransaction(tx: Tx) {
  fake.db.$transaction.mockImplementation(async (fn: (client: Tx) => unknown) => fn(tx));
  return tx;
}

function fd(entries: Record<string, string | string[]>): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries(entries)) {
    if (Array.isArray(value)) {
      for (const item of value) form.append(key, item);
    } else {
      form.set(key, value);
    }
  }
  return form;
}

beforeEach(() => {
  vi.clearAllMocks();
  // clearAllMocks keeps implementations; reset the per-test reads so a stubbed
  // expense/group cannot leak into the next case.
  fake.db.expense.findFirst.mockReset();
  fake.db.group.findFirst.mockReset();
  fake.db.group.findMany.mockReset();
  fake.db.group.findMany.mockResolvedValue([]);
  fake.db.user.findUnique.mockReset();
  fake.db.contact.findMany.mockReset();
  fake.db.$queryRaw.mockReset();
  fake.db.user.findFirst.mockReset();
  fake.db.contact.findUnique.mockReset();
  fake.db.contact.upsert.mockReset();
  fake.db.user.findMany.mockReset();
  fake.db.expenseSplit.findFirst.mockReset();
  fake.db.settlement.findFirst.mockReset();
  fake.db.settlement.findUnique.mockReset();
  fake.db.groupPlanShare.findFirst.mockReset();
  fake.db.groupPlanShare.update.mockReset();
  fake.db.groupPlanShare.findMany.mockReset();
  vi.mocked(fetchExchangeRateServer).mockReset();
  vi.mocked(getCurrentUser).mockResolvedValue(VIEWER);
  fake.db.group.create.mockResolvedValue({ id: GROUP });
});

describe('createGroup', () => {
  it('creates the owner membership for the creator', async () => {
    fake.db.user.findUnique.mockResolvedValue({ currency: 'HKD' });

    await createGroup(undefined, fd({ name: 'Trip', description: 'Tokyo' }));

    expect(fake.db.group.create).toHaveBeenCalledWith({
      data: {
        name: 'Trip',
        description: 'Tokyo',
        sharedCurrency: 'HKD',
        members: { create: { userId: VIEWER.id, role: 'owner' } },
      },
    });
  });

  it('defaults sharedCurrency from the creator home currency', async () => {
    fake.db.user.findUnique.mockResolvedValue({ currency: 'USD' });

    await createGroup(undefined, fd({ name: 'Trip' }));

    expect(fake.db.group.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ sharedCurrency: 'USD' }),
      }),
    );
  });

  it('falls back to HKD when the creator currency is missing or invalid', async () => {
    fake.db.user.findUnique.mockResolvedValue({ currency: 'NOPE' });

    await createGroup(undefined, fd({ name: 'Trip' }));

    expect(fake.db.group.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ sharedCurrency: 'HKD' }),
      }),
    );
  });

  it('accepts a valid shared currency choice without reading the user', async () => {
    await createGroup(undefined, fd({ name: 'Trip', sharedCurrency: 'EUR' }));

    expect(fake.db.user.findUnique).not.toHaveBeenCalled();
    expect(fake.db.group.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ sharedCurrency: 'EUR' }),
      }),
    );
  });

  it('rejects an invalid shared currency before creating', async () => {
    await expect(
      createGroup(undefined, fd({ name: 'Trip', sharedCurrency: 'XXX' })),
    ).resolves.toEqual({ error: 'Invalid currency.' });
    expect(fake.db.group.create).not.toHaveBeenCalled();
  });
});

describe('createExpense (member retention)', () => {
  it('lets a plain member add a group expense', async () => {
    fake.db.user.findUnique.mockResolvedValue({ currency: 'HKD' });

    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.group.findFirst.mockResolvedValue({
      id: GROUP,
      members: [{ userId: VIEWER.id }, { userId: 'user-2' }],
    });
    tx.expense.create.mockResolvedValue({
      id: 'expense-1',
      groupId: GROUP,
      paidById: VIEWER.id,
      splits: [{ userId: VIEWER.id }, { userId: 'user-2' }],
    });

    await createExpense(
      undefined,
      fd({
        groupId: GROUP,
        amount: '10.00',
        paidById: VIEWER.id,
        currency: 'HKD',
        occurredAt: '2026-01-15',
        [`amount_${VIEWER.id}`]: '0.00',
        'amount_user-2': '10.00',
      }),
    );

    expect(tx.expense.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ groupId: GROUP, paidById: VIEWER.id }),
      }),
    );
    expect(rebuildPairAllocations).not.toHaveBeenCalled();
  });

  it('accepts a natural payer share as part of the exact all-shares total', async () => {
    fake.db.user.findUnique.mockResolvedValue({ currency: 'HKD' });

    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.group.findFirst.mockResolvedValue({
      id: GROUP,
      members: [{ userId: VIEWER.id }, { userId: PAYER }],
    });
    tx.expense.create.mockResolvedValue({
      id: 'expense-1',
      groupId: GROUP,
      paidById: VIEWER.id,
      splits: [{ userId: VIEWER.id }, { userId: PAYER }],
    });

    await createExpense(
      undefined,
      fd({
        groupId: GROUP,
        amount: '10.00',
        paidById: VIEWER.id,
        currency: 'HKD',
        occurredAt: '2026-01-15',
        [`amount_${VIEWER.id}`]: '4.00',
        [`amount_${PAYER}`]: '6.00',
      }),
    );

    expect(tx.expense.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          paidById: VIEWER.id,
          splits: {
            create: [
              { userId: VIEWER.id, amount: dec(4) },
              { userId: PAYER, amount: dec(6) },
            ],
          },
        }),
      }),
    );
    expect(rebuildPairAllocations).not.toHaveBeenCalled();
  });

  it('rejects a natural-share sum that does not match the total', async () => {
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.group.findFirst.mockResolvedValue({
      id: GROUP,
      members: [{ userId: VIEWER.id }, { userId: PAYER }],
    });

    await expect(
      createExpense(
        undefined,
        fd({
          groupId: GROUP,
          amount: '10.00',
          paidById: VIEWER.id,
          currency: 'HKD',
          occurredAt: '2026-01-15',
          [`amount_${VIEWER.id}`]: '4.00',
          [`amount_${PAYER}`]: '5.00',
        }),
      ),
    ).resolves.toEqual({ error: 'Splits must add up to 10.00. They total 9.00.' });
    expect(tx.expense.create).not.toHaveBeenCalled();
  });

  it('rejects a group expense whose only participant is the payer', async () => {
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.group.findFirst.mockResolvedValue({ id: GROUP, members: [{ userId: VIEWER.id }] });

    await expect(
      createExpense(
        undefined,
        fd({
          groupId: GROUP,
          amount: '10.00',
          paidById: VIEWER.id,
          currency: 'HKD',
          occurredAt: '2026-01-15',
          [`amount_${VIEWER.id}`]: '10.00',
        }),
      ),
    ).resolves.toEqual({ error: 'Choose at least one person to split with.' });
    expect(tx.expense.create).not.toHaveBeenCalled();
  });

  it('accepts a subset of group members as participants', async () => {
    fake.db.user.findUnique.mockResolvedValue({ currency: 'HKD' });

    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.group.findFirst.mockResolvedValue({
      id: GROUP,
      members: [{ userId: VIEWER.id }, { userId: PAYER }, { userId: 'user-3' }],
    });
    tx.expense.create.mockResolvedValue({
      id: 'expense-1',
      groupId: GROUP,
      paidById: VIEWER.id,
      splits: [{ userId: VIEWER.id }, { userId: PAYER }],
    });

    await expect(
      createExpense(
        undefined,
        fd({
          groupId: GROUP,
          amount: '10.00',
          paidById: VIEWER.id,
          currency: 'HKD',
          occurredAt: '2026-01-15',
          participantId: [VIEWER.id, PAYER],
          [`amount_${VIEWER.id}`]: '4.00',
          [`amount_${PAYER}`]: '6.00',
        }),
      ),
    ).resolves.toEqual({ ok: true });

    expect(tx.expense.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          splits: {
            create: [
              { userId: VIEWER.id, amount: dec(4) },
              { userId: PAYER, amount: dec(6) },
            ],
          },
        }),
      }),
    );
    expect(rebuildPairAllocations).not.toHaveBeenCalled();
  });

  it('rejects a group expense participant who is not a group member', async () => {
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.group.findFirst.mockResolvedValue({
      id: GROUP,
      members: [{ userId: VIEWER.id }, { userId: PAYER }],
    });

    await expect(
      createExpense(
        undefined,
        fd({
          groupId: GROUP,
          amount: '10.00',
          paidById: VIEWER.id,
          currency: 'HKD',
          occurredAt: '2026-01-15',
          participantId: [VIEWER.id, 'outsider'],
          [`amount_${VIEWER.id}`]: '4.00',
          amount_outsider: '6.00',
        }),
      ),
    ).resolves.toEqual({ error: 'Everyone on a group expense must be a member of the group.' });
    expect(tx.expense.create).not.toHaveBeenCalled();
  });

  it('rejects a group expense subset that excludes the payer', async () => {
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.group.findFirst.mockResolvedValue({
      id: GROUP,
      members: [{ userId: VIEWER.id }, { userId: PAYER }],
    });

    await expect(
      createExpense(
        undefined,
        fd({
          groupId: GROUP,
          amount: '10.00',
          paidById: VIEWER.id,
          currency: 'HKD',
          occurredAt: '2026-01-15',
          participantId: [PAYER],
          [`amount_${PAYER}`]: '10.00',
        }),
      ),
    ).resolves.toEqual({ error: 'The payer must be part of this expense.' });
    expect(tx.expense.create).not.toHaveBeenCalled();
  });

  it('reads group members inside the transaction after the group lock', async () => {
    fake.db.group.findFirst.mockResolvedValue({
      id: GROUP,
      members: [{ userId: VIEWER.id }, { userId: PAYER }],
    });
    fake.db.user.findUnique.mockResolvedValue({ currency: 'HKD' });

    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.group.findFirst.mockResolvedValue({
      id: GROUP,
      members: [{ userId: VIEWER.id }, { userId: PAYER }, { userId: 'user-3' }],
    });
    tx.expense.create.mockResolvedValue({
      id: 'expense-1',
      groupId: GROUP,
      paidById: VIEWER.id,
      splits: [{ userId: VIEWER.id }, { userId: PAYER }, { userId: 'user-3' }],
    });

    await expect(
      createExpense(
        undefined,
        fd({
          groupId: GROUP,
          amount: '10.00',
          paidById: VIEWER.id,
          currency: 'HKD',
          occurredAt: '2026-01-15',
          [`amount_${VIEWER.id}`]: '4.00',
          [`amount_${PAYER}`]: '3.00',
          'amount_user-3': '3.00',
        }),
      ),
    ).resolves.toEqual({ ok: true });

    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.group.findFirst.mock.invocationCallOrder[0],
    );
    expect(fake.db.group.findFirst).not.toHaveBeenCalled();
    expect(tx.expense.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          splits: {
            create: [
              { userId: VIEWER.id, amount: dec(4) },
              { userId: PAYER, amount: dec(3) },
              { userId: 'user-3', amount: dec(3) },
            ],
          },
        }),
      }),
    );
  });

  it('accepts a subset containing a member added before the lock', async () => {
    fake.db.user.findUnique.mockResolvedValue({ currency: 'HKD' });

    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.group.findFirst.mockResolvedValue({
      id: GROUP,
      members: [{ userId: VIEWER.id }, { userId: PAYER }, { userId: 'user-3' }],
    });
    tx.expense.create.mockResolvedValue({
      id: 'expense-1',
      groupId: GROUP,
      paidById: VIEWER.id,
      splits: [{ userId: VIEWER.id }, { userId: 'user-3' }],
    });

    await expect(
      createExpense(
        undefined,
        fd({
          groupId: GROUP,
          amount: '10.00',
          paidById: VIEWER.id,
          currency: 'HKD',
          occurredAt: '2026-01-15',
          participantId: [VIEWER.id, 'user-3'],
          [`amount_${VIEWER.id}`]: '4.00',
          'amount_user-3': '6.00',
        }),
      ),
    ).resolves.toEqual({ ok: true });

    expect(tx.expense.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          splits: {
            create: [
              { userId: VIEWER.id, amount: dec(4) },
              { userId: 'user-3', amount: dec(6) },
            ],
          },
        }),
      }),
    );
  });

  it('rejects a non-member against the transaction member set', async () => {
    fake.db.user.findUnique.mockResolvedValue({ currency: 'HKD' });

    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.group.findFirst.mockResolvedValue({
      id: GROUP,
      members: [{ userId: VIEWER.id }, { userId: PAYER }],
    });

    await expect(
      createExpense(
        undefined,
        fd({
          groupId: GROUP,
          amount: '10.00',
          paidById: VIEWER.id,
          currency: 'HKD',
          occurredAt: '2026-01-15',
          participantId: [VIEWER.id, 'user-3'],
          [`amount_${VIEWER.id}`]: '4.00',
          'amount_user-3': '6.00',
        }),
      ),
    ).resolves.toEqual({ error: 'Everyone on a group expense must be a member of the group.' });
    expect(tx.expense.create).not.toHaveBeenCalled();
  });

  it('rejects a direct expense with no one else to split with', async () => {
    fake.db.contact.findMany.mockResolvedValue([]);

    await expect(
      createExpense(
        undefined,
        fd({
          amount: '10.00',
          paidById: VIEWER.id,
          currency: 'HKD',
          occurredAt: '2026-01-15',
          [`amount_${VIEWER.id}`]: '10.00',
        }),
      ),
    ).resolves.toEqual({ error: 'Choose at least one person to split with.' });
    expect(fake.db.$transaction).not.toHaveBeenCalled();
  });

  it('stores a group expense rate targeting the group shared currency and ignores client rate', async () => {
    fake.db.user.findUnique.mockResolvedValue({ currency: 'HKD' });
    vi.mocked(fetchExchangeRateServer).mockResolvedValue({ rate: 0.14 });
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.group.findFirst.mockResolvedValue({
      id: GROUP,
      sharedCurrency: 'USD',
      members: [{ userId: VIEWER.id }, { userId: PAYER }],
    });
    tx.expense.create.mockResolvedValue({
      id: 'expense-1',
      groupId: GROUP,
      paidById: VIEWER.id,
      splits: [{ userId: VIEWER.id }, { userId: PAYER }],
    });

    await expect(
      createExpense(
        undefined,
        fd({
          groupId: GROUP,
          amount: '14.00',
          paidById: VIEWER.id,
          currency: 'CNY',
          rate: '999',
          rateCurrency: 'HKD',
          occurredAt: '2026-01-15',
          [`amount_${VIEWER.id}`]: '7.00',
          [`amount_${PAYER}`]: '7.00',
        }),
      ),
    ).resolves.toEqual({ ok: true });

    expect(fetchExchangeRateServer).toHaveBeenCalledWith('CNY', 'USD');
    expect(tx.expense.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          currency: 'CNY',
          rate: '0.14',
          rateCurrency: 'CNY',
          rateToCurrency: 'USD',
        }),
      }),
    );
  });

  it('leaves rate fields null when a group expense matches the shared currency', async () => {
    fake.db.user.findUnique.mockResolvedValue({ currency: 'HKD' });
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.group.findFirst.mockResolvedValue({
      id: GROUP,
      sharedCurrency: 'HKD',
      members: [{ userId: VIEWER.id }, { userId: PAYER }],
    });
    tx.expense.create.mockResolvedValue({
      id: 'expense-1',
      groupId: GROUP,
      paidById: VIEWER.id,
      splits: [{ userId: VIEWER.id }, { userId: PAYER }],
    });

    await createExpense(
      undefined,
      fd({
        groupId: GROUP,
        amount: '10.00',
        paidById: VIEWER.id,
        currency: 'HKD',
        occurredAt: '2026-01-15',
        [`amount_${VIEWER.id}`]: '5.00',
        [`amount_${PAYER}`]: '5.00',
      }),
    );

    expect(fetchExchangeRateServer).not.toHaveBeenCalled();
    expect(tx.expense.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ rate: null, rateCurrency: null, rateToCurrency: null }),
      }),
    );
  });

  it('rejects a group expense when the target rate lookup fails', async () => {
    fake.db.user.findUnique.mockResolvedValue({ currency: 'HKD' });
    vi.mocked(fetchExchangeRateServer).mockResolvedValue({ error: 'Rate lookup failed.' });
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.group.findFirst.mockResolvedValue({
      id: GROUP,
      sharedCurrency: 'USD',
      members: [{ userId: VIEWER.id }, { userId: PAYER }],
    });

    await expect(
      createExpense(
        undefined,
        fd({
          groupId: GROUP,
          amount: '14.00',
          paidById: VIEWER.id,
          currency: 'CNY',
          occurredAt: '2026-01-15',
          [`amount_${VIEWER.id}`]: '7.00',
          [`amount_${PAYER}`]: '7.00',
        }),
      ),
    ).resolves.toEqual({ error: 'Rate lookup failed.' });
    expect(tx.expense.create).not.toHaveBeenCalled();
  });

  it('stores a direct expense rate targeting the creator home currency', async () => {
    fake.db.user.findUnique.mockResolvedValue({ currency: 'HKD' });
    fake.db.contact.findMany.mockResolvedValue([{ contactId: PAYER }]);
    fake.db.user.findMany.mockResolvedValue([{ id: VIEWER.id }, { id: PAYER }]);
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.expense.create.mockResolvedValue({
      id: 'expense-1',
      groupId: null,
      paidById: VIEWER.id,
      splits: [{ userId: VIEWER.id }, { userId: PAYER }],
    });

    await expect(
      createExpense(
        undefined,
        fd({
          amount: '10.00',
          paidById: VIEWER.id,
          currency: 'USD',
          rate: '7.8',
          rateCurrency: 'USD',
          occurredAt: '2026-01-15',
          participantId: [VIEWER.id, PAYER],
          [`amount_${VIEWER.id}`]: '5.00',
          [`amount_${PAYER}`]: '5.00',
        }),
      ),
    ).resolves.toEqual({ ok: true });

    expect(tx.expense.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          rate: '7.8',
          rateCurrency: 'USD',
          rateToCurrency: 'HKD',
        }),
      }),
    );
  });
});

describe('updateGroupSharedCurrency', () => {
  const form = (currency = 'USD', groupId = GROUP) => fd({ groupId, currency });

  it('lets the owner change the shared currency', async () => {
    const tx = useTransaction(makeTx({ role: 'owner' }));

    await expect(updateGroupSharedCurrency(undefined, form())).resolves.toEqual({});
    expect(tx.group.update).toHaveBeenCalledWith({
      where: { id: GROUP },
      data: { sharedCurrency: 'USD' },
    });
  });

  it.each(['member', 'admin', ''])('rejects role %j without writing', async (role) => {
    const tx = useTransaction(makeTx({ role }));

    await expect(updateGroupSharedCurrency(undefined, form())).resolves.toEqual({
      error: 'Only the group owner can change this group currency.',
    });
    expect(tx.group.update).not.toHaveBeenCalled();
  });

  it('rejects a non-member and an archived group', async () => {
    const memberTx = useTransaction(makeTx({ role: null }));
    await expect(updateGroupSharedCurrency(undefined, form())).resolves.toEqual({
      error: 'Group not found.',
    });
    expect(memberTx.group.update).not.toHaveBeenCalled();

    const archivedTx = useTransaction(makeTx({ role: 'owner', archived: true }));
    await expect(updateGroupSharedCurrency(undefined, form())).resolves.toEqual({
      error: 'Unarchive this group to change its currency.',
    });
    expect(archivedTx.group.update).not.toHaveBeenCalled();
  });

  it('rejects an invalid currency before opening a transaction', async () => {
    await expect(updateGroupSharedCurrency(undefined, form('XXX'))).resolves.toEqual({
      error: 'Invalid currency.',
    });
    expect(fake.db.$transaction).not.toHaveBeenCalled();
  });

  it('blocks changing currency once the group has an active payment', async () => {
    const tx = useTransaction(makeTx({ role: 'owner' }));
    tx.settlement.count.mockResolvedValue(1);

    await expect(updateGroupSharedCurrency(undefined, form())).resolves.toEqual({
      error: 'Settle up before changing the shared currency.',
    });
    expect(tx.settlement.count).toHaveBeenCalledWith({
      where: { groupId: GROUP, deletedAt: null },
    });
    expect(tx.group.update).not.toHaveBeenCalled();
  });
});

describe('shareGroupPlan', () => {
  const form = () => fd({ groupId: GROUP });
  const dinner = () => ({
    ...ledgerExpense(
      VIEWER.id,
      [
        { userId: VIEWER.id, amount: dec(4) },
        { userId: PAYER, amount: dec(6) },
      ],
      dec(10),
    ),
    note: 'Dinner',
    currency: 'HKD',
    rate: '0.13',
    rateToCurrency: 'USD',
    occurredAt: new Date('2026-01-10T00:00:00.000Z'),
  });

  it('lets any member share an active group with frozen snapshot data', async () => {
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.group.findFirst.mockResolvedValue(
      ledgerGroup({ sharedCurrency: 'USD', expenses: [dinner()] }),
    );

    const result = await shareGroupPlan(undefined, form());

    expect(result).toMatchObject({ ok: true, token: expect.any(String) });
    if (!('token' in result) || !result.snapshot) throw new Error('expected share result');
    expect(result.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(tx.groupPlanShare.create).toHaveBeenCalledTimes(1);
    const saved = tx.groupPlanShare.create.mock.calls[0][0].data;
    expect(saved).toMatchObject({
      token: result.token,
      groupId: GROUP,
      createdById: VIEWER.id,
      revokedAt: null,
    });
    expect(saved.snapshot).toEqual(result.snapshot);
    expect(result.snapshot).toMatchObject({
      version: 2,
      planView: 'converted',
      groupName: 'Trip',
      sharedCurrency: 'USD',
    });
    expect(result.snapshot.expenses[0]).toMatchObject({
      note: 'Dinner',
      currency: 'HKD',
      amountCents: 1000,
      paidByName: 'Owner',
    });
    expect(result.snapshot.plan).toEqual([
      {
        debtorName: 'Partner',
        creditorName: 'Owner',
        currency: 'USD',
        amountCents: 78,
        convertedCents: 78,
      },
    ]);
    expect(new Date(saved.snapshot.sharedAt).getTime()).toBe(
      new Date(result.snapshot.sharedAt).getTime(),
    );
    expect(saved.expiresAt.getTime() - new Date(saved.snapshot.sharedAt).getTime()).toBe(
      72 * 60 * 60 * 1000,
    );
    expect(new Date(saved.snapshot.expiresAt).getTime()).toBe(saved.expiresAt.getTime());
  });

  it('allows sharing an archived group', async () => {
    const tx = useTransaction(makeTx({ role: 'owner', archived: true }));
    tx.group.findFirst.mockResolvedValue(
      ledgerGroup({ archivedAt: new Date('2026-11-01T00:00:00.000Z'), expenses: [dinner()] }),
    );

    await expect(shareGroupPlan(undefined, form())).resolves.toMatchObject({ ok: true });
    expect(tx.groupPlanShare.create).toHaveBeenCalledTimes(1);
  });

  it('freezes the native view when planView is native', async () => {
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.group.findFirst.mockResolvedValue(
      ledgerGroup({ sharedCurrency: 'USD', expenses: [dinner()] }),
    );

    const result = await shareGroupPlan(undefined, fd({ groupId: GROUP, planView: 'native' }));

    expect(result).toMatchObject({ ok: true });
    if (!('snapshot' in result) || !result.snapshot) throw new Error('expected share result');
    expect(result.snapshot).toMatchObject({
      version: 2,
      planView: 'native',
      sharedCurrency: 'USD',
    });
    expect(result.snapshot.plan).toEqual([
      {
        debtorName: 'Partner',
        creditorName: 'Owner',
        currency: 'HKD',
        amountCents: 600,
        convertedCents: null,
      },
    ]);
    expect(result.snapshot.receiverConvertedTotals).toEqual([]);
  });

  it('rejects an invalid plan view before opening a transaction', async () => {
    await expect(
      shareGroupPlan(undefined, fd({ groupId: GROUP, planView: 'other' })),
    ).resolves.toEqual({ error: 'Invalid plan view.' });
    expect(fake.db.$transaction).not.toHaveBeenCalled();
  });

  it('rejects a converted share when a conversion rate is missing', async () => {
    vi.mocked(fetchExchangeRateServer).mockResolvedValue({ error: 'offline' });
    const group = ledgerGroup({
      sharedCurrency: 'USD',
      expenses: [
        {
          ...ledgerExpense(VIEWER.id, [
            { userId: VIEWER.id, amount: dec(4) },
            { userId: PAYER, amount: dec(6) },
          ]),
          currency: 'HKD',
        },
      ],
    });
    fake.db.group.findFirst.mockResolvedValue(group);
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.group.findFirst.mockResolvedValue(group);

    await expect(shareGroupPlan(undefined, form())).resolves.toEqual({
      error: 'Converted plan unavailable — missing rate for HKD.',
    });
    expect(fetchExchangeRateServer).toHaveBeenCalledWith('HKD', 'USD');
    expect(vi.mocked(fetchExchangeRateServer).mock.invocationCallOrder[0]).toBeLessThan(
      fake.db.$transaction.mock.invocationCallOrder[0],
    );
    expect(tx.groupPlanShare.create).not.toHaveBeenCalled();
  });

  it('prefetches fallback rates before locking the group', async () => {
    vi.mocked(fetchExchangeRateServer).mockResolvedValue({ rate: 0.13 });
    const group = ledgerGroup({
      sharedCurrency: 'USD',
      expenses: [{ ...dinner(), rate: null, rateToCurrency: null }],
    });
    fake.db.group.findFirst.mockResolvedValue(group);
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.group.findFirst.mockResolvedValue(group);

    await expect(shareGroupPlan(undefined, form())).resolves.toMatchObject({ ok: true });
    expect(fetchExchangeRateServer).toHaveBeenCalledWith('HKD', 'USD');
    expect(vi.mocked(fetchExchangeRateServer).mock.invocationCallOrder[0]).toBeLessThan(
      fake.db.$transaction.mock.invocationCallOrder[0],
    );
  });

  it('rejects a non-member or deleted group before reading the ledger', async () => {
    const nonMemberTx = useTransaction(makeTx({ role: null }));
    await expect(shareGroupPlan(undefined, form())).resolves.toEqual({
      error: 'Group not found.',
    });
    expect(nonMemberTx.group.findFirst).not.toHaveBeenCalled();
    expect(nonMemberTx.groupPlanShare.create).not.toHaveBeenCalled();

    const deletedTx = useTransaction(makeTx({ role: 'member' }));
    deletedTx.$queryRaw.mockResolvedValue([{ id: GROUP, archivedAt: null, deletedAt: new Date() }]);
    await expect(shareGroupPlan(undefined, form())).resolves.toEqual({
      error: 'Group not found.',
    });
    expect(deletedTx.group.findFirst).not.toHaveBeenCalled();
    expect(deletedTx.groupPlanShare.create).not.toHaveBeenCalled();
  });

  it('rejects a group with no active expenses', async () => {
    const tx = useTransaction(makeTx({ role: 'owner' }));
    tx.group.findFirst.mockResolvedValue(ledgerGroup());

    await expect(shareGroupPlan(undefined, form())).resolves.toEqual({
      error: 'Add an expense before sharing this group.',
    });
    expect(tx.groupPlanShare.create).not.toHaveBeenCalled();
  });
});

describe('revokeGroupPlanShare', () => {
  const form = (groupId = GROUP) => fd({ shareId: 'share-1', groupId });

  it('lets the creator revoke an active share and revalidates the group page', async () => {
    fake.db.groupPlanShare.findFirst.mockResolvedValue({ id: 'share-1', groupId: GROUP });

    await expect(revokeGroupPlanShare(undefined, form())).resolves.toEqual({ ok: true });
    expect(fake.db.groupPlanShare.findFirst).toHaveBeenCalledWith({
      where: {
        id: 'share-1',
        createdById: VIEWER.id,
        revokedAt: null,
        expiresAt: { gt: expect.any(Date) },
        groupId: GROUP,
      },
      select: { id: true, groupId: true },
    });
    expect(fake.db.groupPlanShare.update).toHaveBeenCalledWith({
      where: { id: 'share-1' },
      data: { revokedAt: expect.any(Date) },
    });
  });

  it('returns not found for another member, expired share, or wrong group without writing', async () => {
    fake.db.groupPlanShare.findFirst.mockResolvedValue(null);

    await expect(revokeGroupPlanShare(undefined, form('other-group'))).resolves.toEqual({
      error: 'Share link not found.',
    });
    expect(fake.db.groupPlanShare.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          createdById: VIEWER.id,
          revokedAt: null,
          groupId: 'other-group',
        }),
      }),
    );
    expect(fake.db.groupPlanShare.update).not.toHaveBeenCalled();
  });

  it('rejects a missing share id without querying', async () => {
    await expect(revokeGroupPlanShare(undefined, fd({ groupId: GROUP }))).resolves.toEqual({
      error: 'Share link not found.',
    });
    expect(fake.db.groupPlanShare.findFirst).not.toHaveBeenCalled();
  });
});

describe('renameGroup', () => {
  const form = () => fd({ groupId: GROUP, name: 'New name' });

  it('lets the owner rename', async () => {
    const tx = useTransaction(makeTx({ role: 'owner' }));

    await expect(renameGroup(undefined, form())).resolves.toEqual({});
    expect(tx.group.update).toHaveBeenCalledWith({
      where: { id: GROUP },
      data: { name: 'New name' },
    });
  });

  it.each(['member', 'admin', ''])('rejects role %j without writing', async (role) => {
    const tx = useTransaction(makeTx({ role }));

    await expect(renameGroup(undefined, form())).resolves.toEqual({
      error: 'Only the group owner can rename this group.',
    });
    expect(tx.group.update).not.toHaveBeenCalled();
  });

  it('rejects a non-member without writing', async () => {
    const tx = useTransaction(makeTx({ role: null }));

    await expect(renameGroup(undefined, form())).resolves.toEqual({ error: 'Group not found.' });
    expect(tx.group.update).not.toHaveBeenCalled();
  });
});

describe('archiveGroup', () => {
  const form = () => fd({ groupId: GROUP });

  it('lets the owner archive', async () => {
    const tx = useTransaction(makeTx({ role: 'owner' }));

    await expect(archiveGroup(undefined, form())).resolves.toEqual({});
    expect(tx.group.update).toHaveBeenCalledWith({
      where: { id: GROUP },
      data: { archivedAt: expect.any(Date) },
    });
  });

  it.each(['member', 'admin', ''])('rejects role %j without writing', async (role) => {
    const tx = useTransaction(makeTx({ role }));

    await expect(archiveGroup(undefined, form())).resolves.toEqual({
      error: 'Only the group owner can archive this group.',
    });
    expect(tx.group.update).not.toHaveBeenCalled();
  });

  it('rejects a non-member without writing', async () => {
    const tx = useTransaction(makeTx({ role: null }));

    await expect(archiveGroup(undefined, form())).resolves.toEqual({ error: 'Group not found.' });
    expect(tx.group.update).not.toHaveBeenCalled();
  });
});

describe('unarchiveGroup', () => {
  const form = () => fd({ groupId: GROUP });

  it('lets the owner unarchive', async () => {
    const tx = useTransaction(makeTx({ role: 'owner', archived: true }));

    await expect(unarchiveGroup(undefined, form())).resolves.toEqual({});
    expect(tx.group.update).toHaveBeenCalledWith({
      where: { id: GROUP },
      data: { archivedAt: null },
    });
  });

  it.each(['member', 'admin', ''])('rejects role %j without writing', async (role) => {
    const tx = useTransaction(makeTx({ role, archived: true }));

    await expect(unarchiveGroup(undefined, form())).resolves.toEqual({
      error: 'Only the group owner can unarchive this group.',
    });
    expect(tx.group.update).not.toHaveBeenCalled();
  });

  it('rejects a non-member without writing', async () => {
    const tx = useTransaction(makeTx({ role: null, archived: true }));

    await expect(unarchiveGroup(undefined, form())).resolves.toEqual({ error: 'Group not found.' });
    expect(tx.group.update).not.toHaveBeenCalled();
  });
});

describe('transferGroupOwnership', () => {
  const form = (targetUserId = 'user-2') => fd({ groupId: GROUP, targetUserId });
  const targetMember = {
    id: 'membership-2',
    user: { email: 'friend@example.com', deletedAt: null },
  };

  it('lets the owner swap roles atomically', async () => {
    const tx = useTransaction(
      makeTx({
        role: 'owner',
        membershipLookups: [{ id: 'membership-1', role: 'owner' }, targetMember],
      }),
    );

    await expect(transferGroupOwnership(undefined, form())).resolves.toEqual({});
    expect(tx.groupMember.update).toHaveBeenCalledWith({
      where: { id: 'membership-2' },
      data: { role: 'owner' },
    });
    expect(tx.groupMember.updateMany).toHaveBeenCalledWith({
      where: { groupId: GROUP, userId: VIEWER.id },
      data: { role: 'member' },
    });
  });

  it.each(['member', 'admin', ''])('rejects role %j without writing', async (role) => {
    const tx = useTransaction(makeTx({ role }));

    await expect(transferGroupOwnership(undefined, form())).resolves.toEqual({
      error: 'Only the group owner can transfer ownership.',
    });
    expect(tx.groupMember.update).not.toHaveBeenCalled();
    expect(tx.groupMember.updateMany).not.toHaveBeenCalled();
  });

  it('rejects the owner of an archived group without writing', async () => {
    const tx = useTransaction(makeTx({ role: 'owner', archived: true }));

    await expect(transferGroupOwnership(undefined, form())).resolves.toEqual({
      error: 'Unarchive this group before transferring ownership.',
    });
    expect(tx.groupMember.update).not.toHaveBeenCalled();
    expect(tx.groupMember.updateMany).not.toHaveBeenCalled();
  });

  it('rejects a ghost target without writing', async () => {
    const tx = useTransaction(
      makeTx({
        role: 'owner',
        membershipLookups: [
          { id: 'membership-1', role: 'owner' },
          { id: 'membership-2', user: { email: null, deletedAt: null } },
        ],
      }),
    );

    await expect(transferGroupOwnership(undefined, form())).resolves.toEqual({
      error: 'Only a member with an account can own this group.',
    });
    expect(tx.groupMember.update).not.toHaveBeenCalled();
    expect(tx.groupMember.updateMany).not.toHaveBeenCalled();
  });

  it('rejects a soft-deleted target without writing', async () => {
    const tx = useTransaction(
      makeTx({
        role: 'owner',
        membershipLookups: [
          { id: 'membership-1', role: 'owner' },
          { id: 'membership-2', user: { email: 'gone@example.com', deletedAt: new Date() } },
        ],
      }),
    );

    await expect(transferGroupOwnership(undefined, form())).resolves.toEqual({
      error: 'Only a member with an account can own this group.',
    });
    expect(tx.groupMember.update).not.toHaveBeenCalled();
    expect(tx.groupMember.updateMany).not.toHaveBeenCalled();
  });

  it('rejects a non-member target without writing', async () => {
    const tx = useTransaction(
      makeTx({
        role: 'owner',
        membershipLookups: [{ id: 'membership-1', role: 'owner' }, null],
      }),
    );

    await expect(transferGroupOwnership(undefined, form())).resolves.toEqual({
      error: 'That person is not a member of this group.',
    });
    expect(tx.groupMember.update).not.toHaveBeenCalled();
    expect(tx.groupMember.updateMany).not.toHaveBeenCalled();
  });

  it('rejects transferring to yourself before opening a transaction', async () => {
    await expect(transferGroupOwnership(undefined, form(VIEWER.id))).resolves.toEqual({
      error: 'You already own this group. Choose another member.',
    });
    expect(fake.db.$transaction).not.toHaveBeenCalled();
  });

  it('rejects a missing target without opening a transaction', async () => {
    await expect(transferGroupOwnership(undefined, fd({ groupId: GROUP }))).resolves.toEqual({
      error: 'Choose a member to make the owner.',
    });
    expect(fake.db.$transaction).not.toHaveBeenCalled();
  });
});

describe('deleteGroup', () => {
  const form = () => fd({ groupId: GROUP });

  it('lets the owner delete an empty group', async () => {
    const tx = useTransaction(makeTx({ role: 'owner' }));
    tx.group.findFirst.mockResolvedValue(ledgerGroup());

    await expect(deleteGroup(undefined, form())).resolves.toBeUndefined();
    expect(tx.group.update).toHaveBeenCalledWith({
      where: { id: GROUP },
      data: { deletedAt: expect.any(Date) },
    });
    expect(tx.groupPlanShare.updateMany).toHaveBeenCalledWith({
      where: { groupId: GROUP, revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(rebuildPairAllocations).not.toHaveBeenCalled();
  });

  it('deletes a group whose only positive share belongs to its payer', async () => {
    const tx = useTransaction(makeTx({ role: 'owner' }));
    tx.group.findFirst.mockResolvedValue(
      ledgerGroup({
        expenses: [ledgerExpense(VIEWER.id, [{ userId: VIEWER.id, amount: dec(92.01) }])],
      }),
    );

    await expect(deleteGroup(undefined, form())).resolves.toBeUndefined();
    expect(tx.group.update).toHaveBeenCalled();
  });

  it('allows deletion after a group payment squares the plan', async () => {
    const tx = useTransaction(makeTx({ role: 'owner' }));
    tx.group.findFirst.mockResolvedValue(
      ledgerGroup({
        expenses: [
          ledgerExpense(VIEWER.id, [
            { userId: VIEWER.id, amount: dec(4) },
            { userId: PAYER, amount: dec(6) },
          ]),
        ],
        settlements: [
          {
            id: 'settlement-1',
            fromUserId: PAYER,
            toUserId: VIEWER.id,
            amount: dec(6),
            currency: 'HKD',
            occurredAt: new Date(),
            note: null,
          },
        ],
      }),
    );

    await expect(deleteGroup(undefined, form())).resolves.toBeUndefined();
    expect(tx.group.update).toHaveBeenCalled();
  });

  it('blocks deletion while the simplified plan has open transfers', async () => {
    const tx = useTransaction(makeTx({ role: 'owner' }));
    tx.group.findFirst.mockResolvedValue(
      ledgerGroup({
        expenses: [
          ledgerExpense(VIEWER.id, [
            { userId: VIEWER.id, amount: dec(4) },
            { userId: PAYER, amount: dec(6) },
          ]),
        ],
      }),
    );

    await expect(deleteGroup(undefined, form())).resolves.toEqual({
      error: 'Settle up before deleting this group.',
    });
    expect(tx.group.update).not.toHaveBeenCalled();
    expect(tx.groupPlanShare.updateMany).not.toHaveBeenCalled();
  });

  it('allows deleting a legacy-settled group when conversion is unavailable', async () => {
    const tx = useTransaction(makeTx({ role: 'owner' }));
    tx.group.findFirst.mockResolvedValue(
      ledgerGroup({
        sharedCurrency: 'USD',
        expenses: [
          {
            ...ledgerExpense(PAYER, [
              { userId: PAYER, amount: dec(4) },
              { userId: VIEWER.id, amount: dec(6) },
            ]),
            currency: 'HKD',
          },
        ],
        settlements: [
          {
            id: 'legacy-payment',
            fromUserId: VIEWER.id,
            toUserId: PAYER,
            amount: dec(6),
            currency: 'HKD',
            occurredAt: new Date(),
            note: null,
          },
        ],
      }),
    );

    await expect(deleteGroup(undefined, form())).resolves.toBeUndefined();
    expect(tx.group.update).toHaveBeenCalled();
  });

  it('blocks deleting when conversion is unavailable and the native plan still has rows', async () => {
    const tx = useTransaction(makeTx({ role: 'owner' }));
    tx.group.findFirst.mockResolvedValue(
      ledgerGroup({
        sharedCurrency: 'USD',
        expenses: [
          {
            ...ledgerExpense(PAYER, [
              { userId: PAYER, amount: dec(4) },
              { userId: VIEWER.id, amount: dec(6) },
            ]),
            currency: 'HKD',
          },
        ],
      }),
    );

    await expect(deleteGroup(undefined, form())).resolves.toEqual({
      error: 'Settle up before deleting this group.',
    });
    expect(tx.group.update).not.toHaveBeenCalled();
  });

  it.each(['member', 'admin', ''])('rejects role %j before reading the ledger', async (role) => {
    const tx = useTransaction(makeTx({ role }));

    await expect(deleteGroup(undefined, form())).resolves.toEqual({
      error: 'Only the group owner can delete this group.',
    });
    expect(tx.group.findFirst).not.toHaveBeenCalled();
    expect(tx.group.update).not.toHaveBeenCalled();
  });

  it('rejects a non-member before reading the ledger', async () => {
    const tx = useTransaction(makeTx({ role: null }));

    await expect(deleteGroup(undefined, form())).resolves.toEqual({ error: 'Group not found.' });
    expect(tx.group.findFirst).not.toHaveBeenCalled();
    expect(tx.group.update).not.toHaveBeenCalled();
    expect(tx.groupPlanShare.updateMany).not.toHaveBeenCalled();
  });
});

describe('inviteToGroup', () => {
  const form = () => fd({ groupId: GROUP, email: 'friend@example.com' });

  it('lets the owner invite', async () => {
    const tx = useTransaction(
      makeTx({
        role: 'owner',
        membershipLookups: [{ id: 'membership-1', role: 'owner' }, null],
      }),
    );

    await expect(inviteToGroup(undefined, form())).resolves.toEqual({ ok: true });
    expect(tx.groupInvite.create).toHaveBeenCalledWith({
      data: { groupId: GROUP, email: 'friend@example.com', inviterId: VIEWER.id },
    });
  });

  it.each(['member', 'admin', ''])('rejects role %j without inviting', async (role) => {
    const tx = useTransaction(makeTx({ role }));

    await expect(inviteToGroup(undefined, form())).resolves.toEqual({
      error: 'Only the group owner can invite people.',
    });
    expect(tx.groupInvite.create).not.toHaveBeenCalled();
  });

  it('rejects a non-member without inviting', async () => {
    const tx = useTransaction(makeTx({ role: null }));

    await expect(inviteToGroup(undefined, form())).resolves.toEqual({ error: 'Group not found.' });
    expect(tx.groupInvite.create).not.toHaveBeenCalled();
  });
});

describe('addContactToGroup', () => {
  const form = (contactId = 'user-2') => fd({ groupId: GROUP, contactId });

  it('adds a registered contact as a member and records a joined invite', async () => {
    const tx = useTransaction(
      makeTx({
        role: 'owner',
        membershipLookups: [{ id: 'membership-1', role: 'owner' }, null],
      }),
    );
    tx.contact.findFirst.mockResolvedValue({
      contact: { id: 'user-2', email: 'Friend@Example.com', isRegistered: true },
    });

    await expect(addContactToGroup(undefined, form())).resolves.toEqual({ ok: true });
    expect(tx.contact.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { ownerId: VIEWER.id, contactId: 'user-2', contact: { deletedAt: null } },
      }),
    );
    expect(tx.groupMember.create).toHaveBeenCalledWith({
      data: { groupId: GROUP, userId: 'user-2', role: 'member' },
    });
    expect(tx.groupInvite.create).toHaveBeenCalledWith({
      data: {
        groupId: GROUP,
        email: 'friend@example.com',
        inviterId: VIEWER.id,
        status: 'joined',
        resolvedAt: expect.any(Date),
      },
    });
  });

  it('adds a ghost contact as a member without creating an invite', async () => {
    const tx = useTransaction(
      makeTx({
        role: 'owner',
        membershipLookups: [{ id: 'membership-1', role: 'owner' }, null],
      }),
    );
    tx.contact.findFirst.mockResolvedValue({
      contact: { id: 'ghost-1', email: null, isRegistered: false },
    });

    await expect(addContactToGroup(undefined, form('ghost-1'))).resolves.toEqual({ ok: true });
    expect(tx.groupMember.create).toHaveBeenCalledWith({
      data: { groupId: GROUP, userId: 'ghost-1', role: 'member' },
    });
    expect(tx.groupInvite.create).not.toHaveBeenCalled();
  });

  it('marks an existing pending invite joined instead of creating a duplicate', async () => {
    const tx = useTransaction(
      makeTx({
        role: 'owner',
        membershipLookups: [{ id: 'membership-1', role: 'owner' }, null],
      }),
    );
    tx.contact.findFirst.mockResolvedValue({
      contact: { id: 'user-2', email: 'friend@example.com', isRegistered: true },
    });
    tx.groupInvite.findFirst.mockResolvedValue({ id: 'invite-1', status: 'pending' });

    await expect(addContactToGroup(undefined, form())).resolves.toEqual({ ok: true });
    expect(tx.groupInvite.update).toHaveBeenCalledWith({
      where: { id: 'invite-1' },
      data: { status: 'joined', resolvedAt: expect.any(Date) },
    });
    expect(tx.groupInvite.create).not.toHaveBeenCalled();
  });

  it('rejects someone who is already a member', async () => {
    const tx = useTransaction(
      makeTx({
        role: 'owner',
        membershipLookups: [{ id: 'membership-1', role: 'owner' }, { id: 'membership-2' }],
      }),
    );
    tx.contact.findFirst.mockResolvedValue({
      contact: { id: 'user-2', email: 'friend@example.com', isRegistered: true },
    });

    await expect(addContactToGroup(undefined, form())).resolves.toEqual({
      error: 'Already a member of this group.',
    });
    expect(tx.groupMember.create).not.toHaveBeenCalled();
  });

  it('rejects a contact the owner does not have', async () => {
    const tx = useTransaction(
      makeTx({
        role: 'owner',
        membershipLookups: [{ id: 'membership-1', role: 'owner' }, null],
      }),
    );

    await expect(addContactToGroup(undefined, form('stranger'))).resolves.toEqual({
      error: 'Contact not found.',
    });
    expect(tx.groupMember.create).not.toHaveBeenCalled();
  });

  it.each(['member', 'admin', ''])('rejects role %j without adding', async (role) => {
    const tx = useTransaction(makeTx({ role }));

    await expect(addContactToGroup(undefined, form())).resolves.toEqual({
      error: 'Only the group owner can add people.',
    });
    expect(tx.groupMember.create).not.toHaveBeenCalled();
  });

  it('rejects a non-member without adding', async () => {
    const tx = useTransaction(makeTx({ role: null }));

    await expect(addContactToGroup(undefined, form())).resolves.toEqual({
      error: 'Group not found.',
    });
    expect(tx.groupMember.create).not.toHaveBeenCalled();
  });

  it('rejects an archived group', async () => {
    const tx = useTransaction(makeTx({ role: 'owner', archived: true }));

    await expect(addContactToGroup(undefined, form())).resolves.toEqual({
      error: 'This group is archived. Unarchive it to add people.',
    });
    expect(tx.groupMember.create).not.toHaveBeenCalled();
  });
});

describe('findPerson', () => {
  it('finds a registered user by exact email and reports contact status', async () => {
    fake.db.user.findFirst.mockResolvedValue({ id: 'user-2', name: 'Marco' });
    fake.db.contact.findUnique.mockResolvedValue({ id: 'contact-1' });

    await expect(findPerson(undefined, fd({ query: ' Marco@Example.com ' }))).resolves.toEqual({
      person: { id: 'user-2', name: 'Marco', isContact: true },
    });
    expect(fake.db.user.findFirst).toHaveBeenCalledWith({
      where: {
        email: { equals: 'marco@example.com', mode: 'insensitive' },
        isRegistered: true,
        deletedAt: null,
        id: { not: VIEWER.id },
      },
      select: { id: true, name: true },
    });
  });

  it('finds a registered user by phone digits', async () => {
    fake.db.$queryRaw.mockResolvedValue([{ id: 'user-2', name: 'Marco' }]);
    fake.db.contact.findUnique.mockResolvedValue(null);

    await expect(findPerson(undefined, fd({ query: '+852 9123 4567' }))).resolves.toEqual({
      person: { id: 'user-2', name: 'Marco', isContact: false },
    });
    expect(fake.db.$queryRaw).toHaveBeenCalled();
  });

  it('rejects an ambiguous phone suffix', async () => {
    fake.db.$queryRaw.mockResolvedValue([
      { id: 'user-2', name: 'Marco' },
      { id: 'user-3', name: 'Marco Two' },
    ]);

    await expect(findPerson(undefined, fd({ query: '91234567' }))).resolves.toEqual({
      error: 'That number matches more than one person. Include the country code.',
    });
  });

  it('returns guidance when nobody matches', async () => {
    fake.db.user.findFirst.mockResolvedValue(null);

    await expect(findPerson(undefined, fd({ query: 'nobody@example.com' }))).resolves.toEqual({
      error: 'No one on Stewards matches that. Add them as a person, or send an invite.',
    });
  });

  it('rejects own email without querying', async () => {
    await expect(findPerson(undefined, fd({ query: 'owner@example.com' }))).resolves.toEqual({
      error: "That's your own email.",
    });
    expect(fake.db.user.findFirst).not.toHaveBeenCalled();
  });

  it('does not search by name', async () => {
    await expect(findPerson(undefined, fd({ query: 'Marco' }))).resolves.toEqual({
      error: 'Search by full phone number or exact email address.',
    });
    expect(fake.db.user.findFirst).not.toHaveBeenCalled();
    expect(fake.db.$queryRaw).not.toHaveBeenCalled();
  });
});

describe('addExistingContact', () => {
  it('adds a registered user to the viewer contacts', async () => {
    fake.db.user.findFirst.mockResolvedValue({ id: 'user-2' });

    await expect(addExistingContact(undefined, fd({ contactId: 'user-2' }))).resolves.toEqual({
      added: true,
      contactId: 'user-2',
    });
    expect(fake.db.contact.upsert).toHaveBeenCalledWith({
      where: { ownerId_contactId: { ownerId: VIEWER.id, contactId: 'user-2' } },
      create: { ownerId: VIEWER.id, contactId: 'user-2' },
      update: {},
    });
  });

  it('rejects a ghost or missing user', async () => {
    fake.db.user.findFirst.mockResolvedValue(null);

    await expect(addExistingContact(undefined, fd({ contactId: 'ghost-1' }))).resolves.toEqual({
      error: 'Person not found.',
    });
    expect(fake.db.contact.upsert).not.toHaveBeenCalled();
  });

  it('rejects adding yourself', async () => {
    fake.db.user.findFirst.mockResolvedValue({ id: VIEWER.id });

    await expect(addExistingContact(undefined, fd({ contactId: VIEWER.id }))).resolves.toEqual({
      error: 'Person not found.',
    });
    expect(fake.db.contact.upsert).not.toHaveBeenCalled();
  });
});

describe('cancelInvite', () => {
  const form = () => fd({ groupId: GROUP, inviteId: 'invite-1' });

  it('lets the owner cancel a pending invite', async () => {
    const tx = useTransaction(makeTx({ role: 'owner' }));

    await expect(cancelInvite(undefined, form())).resolves.toBeUndefined();
    expect(tx.groupInvite.deleteMany).toHaveBeenCalledWith({
      where: { id: 'invite-1', groupId: GROUP, status: 'pending' },
    });
  });

  it.each(['member', 'admin', ''])('rejects role %j without deleting', async (role) => {
    const tx = useTransaction(makeTx({ role }));

    await expect(cancelInvite(undefined, form())).resolves.toEqual({
      error: 'Only the group owner can cancel invites.',
    });
    expect(tx.groupInvite.deleteMany).not.toHaveBeenCalled();
  });

  it('rejects a non-member without deleting', async () => {
    const tx = useTransaction(makeTx({ role: null }));

    await expect(cancelInvite(undefined, form())).resolves.toEqual({ error: 'Group not found.' });
    expect(tx.groupInvite.deleteMany).not.toHaveBeenCalled();
  });
});

describe('deleteExpense (member retention)', () => {
  it('lets a plain member soft-delete a group expense', async () => {
    fake.db.expense.findFirst.mockResolvedValue({
      groupId: GROUP,
      paidById: PAYER,
      splits: [{ userId: VIEWER.id }],
    });
    const tx = useTransaction(makeTx({ role: 'member' }));

    await expect(deleteExpense(undefined, fd({ expenseId: 'expense-1' }))).resolves.toBeUndefined();

    expect(tx.expense.update).toHaveBeenCalledWith({
      where: { id: 'expense-1' },
      data: { deletedAt: expect.any(Date) },
    });
    expect(rebuildPairAllocations).not.toHaveBeenCalled();
  });

  it('lets a group member delete an expense they are not part of', async () => {
    fake.db.expense.findFirst.mockResolvedValue({
      groupId: GROUP,
      paidById: PAYER,
      splits: [{ userId: PAYER }],
    });
    const tx = useTransaction(makeTx({ role: 'member' }));

    await expect(deleteExpense(undefined, fd({ expenseId: 'expense-1' }))).resolves.toBeUndefined();

    expect(tx.expense.update).toHaveBeenCalledWith({
      where: { id: 'expense-1' },
      data: { deletedAt: expect.any(Date) },
    });
  });

  it('rejects a non-member who is not part of the expense', async () => {
    fake.db.expense.findFirst.mockResolvedValue({
      groupId: GROUP,
      paidById: PAYER,
      splits: [{ userId: PAYER }],
    });
    const tx = useTransaction(makeTx({ role: null }));

    await expect(deleteExpense(undefined, fd({ expenseId: 'expense-1' }))).resolves.toEqual({
      error: 'Expense not found.',
    });
    expect(tx.expense.update).not.toHaveBeenCalled();
  });
});

describe('editExpense (participant editing)', () => {
  const groupExpense = (splits: string[] = [VIEWER.id, PAYER]) => ({
    groupId: GROUP,
    paidById: VIEWER.id,
    splits: splits.map((userId) => ({ userId })),
  });

  const directExpense = (splits: string[] = [VIEWER.id, PAYER]) => ({
    groupId: null,
    paidById: VIEWER.id,
    splits: splits.map((userId) => ({ userId })),
  });

  // The in-transaction re-read has split ids and the payer as they exist after
  // the lock.
  const freshShape = (splits: string[] = [VIEWER.id, PAYER], paidById = VIEWER.id) => ({
    paidById,
    splits: splits.map((userId, index) => ({ id: `split-${index + 1}`, userId })),
  });

  const editForm = (
    participantIds: string[],
    amounts: Record<string, string> = {},
    paidById = VIEWER.id,
    amount = '10.00',
  ) =>
    fd({
      expenseId: 'expense-1',
      amount,
      paidById,
      occurredAt: '2026-01-15',
      participantIds,
      [`amount_${VIEWER.id}`]: '0.00',
      ...Object.fromEntries(
        Object.entries(amounts).map(([userId, amount]) => [`amount_${userId}`, amount]),
      ),
    });

  it('lets a plain member edit splits on a group expense', async () => {
    fake.db.expense.findFirst.mockResolvedValue(groupExpense());
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.expense.findFirst.mockResolvedValue(freshShape());

    await editExpense(undefined, editForm([VIEWER.id, PAYER], { [PAYER]: '10.00' }));

    expect(tx.expense.update).toHaveBeenCalledWith({
      where: { id: 'expense-1' },
      data: expect.objectContaining({ paidById: VIEWER.id }),
    });
    expect(tx.expenseSplit.upsert).toHaveBeenCalledTimes(2);
    expect(tx.settlementAllocation.deleteMany).not.toHaveBeenCalled();
    expect(resetPayerSelfSplit).not.toHaveBeenCalled();
    expect(rebuildPairAllocations).not.toHaveBeenCalled();
  });

  it('lets a group member edit an expense they are not part of', async () => {
    fake.db.expense.findFirst.mockResolvedValue({
      groupId: GROUP,
      paidById: PAYER,
      splits: [{ userId: PAYER }, { userId: 'user-3' }],
    });
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.expense.findFirst.mockResolvedValue({
      ...freshShape([PAYER, 'user-3'], PAYER),
      groupId: GROUP,
    });

    await editExpense(
      undefined,
      editForm([PAYER, 'user-3'], { [PAYER]: '4.00', 'user-3': '6.00' }, PAYER),
    );

    expect(tx.expense.update).toHaveBeenCalledWith({
      where: { id: 'expense-1' },
      data: expect.objectContaining({ paidById: PAYER }),
    });
    expect(tx.expenseSplit.upsert).toHaveBeenCalledTimes(2);
  });

  it('rejects a non-member editing an expense they are not part of', async () => {
    fake.db.expense.findFirst.mockResolvedValue({
      groupId: GROUP,
      paidById: PAYER,
      splits: [{ userId: PAYER }, { userId: 'user-3' }],
    });
    const tx = useTransaction(makeTx({ role: null }));
    tx.expense.findFirst.mockResolvedValue({
      ...freshShape([PAYER, 'user-3'], PAYER),
      groupId: GROUP,
    });

    await expect(
      editExpense(
        undefined,
        editForm([PAYER, 'user-3'], { [PAYER]: '4.00', 'user-3': '6.00' }, PAYER),
      ),
    ).resolves.toEqual({ error: 'Expense not found.' });
    expect(tx.expense.update).not.toHaveBeenCalled();
  });

  it('adds a new group member to the split', async () => {
    fake.db.expense.findFirst.mockResolvedValue(groupExpense());
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.expense.findFirst.mockResolvedValue(freshShape());
    tx.groupMember.findMany.mockResolvedValue([
      { userId: VIEWER.id },
      { userId: PAYER },
      { userId: 'user-3' },
    ]);

    await editExpense(
      undefined,
      editForm([VIEWER.id, PAYER, 'user-3'], { [PAYER]: '6.00', 'user-3': '4.00' }),
    );

    expect(tx.expenseSplit.upsert).toHaveBeenCalledTimes(3);
    expect(tx.expenseSplit.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ userId: 'user-3', amount: dec(4) }),
      }),
    );
    expect(tx.expenseSplit.deleteMany).not.toHaveBeenCalled();
    expect(rebuildPairAllocations).not.toHaveBeenCalled();
  });

  it('removes a participant without rebuilding pairs', async () => {
    fake.db.expense.findFirst.mockResolvedValue(groupExpense([VIEWER.id, PAYER, 'user-3']));
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.expense.findFirst.mockResolvedValue(freshShape([VIEWER.id, PAYER, 'user-3']));

    await editExpense(undefined, editForm([VIEWER.id, PAYER], { [PAYER]: '10.00' }));

    expect(tx.settlementAllocation.deleteMany).toHaveBeenCalledWith({
      where: { splitId: { in: ['split-3'] } },
    });
    expect(tx.expenseSplit.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['split-3'] } },
    });
    expect(rebuildPairAllocations).not.toHaveBeenCalled();
  });

  it('removes a settled share without a group pair rebuild', async () => {
    fake.db.expense.findFirst.mockResolvedValue(groupExpense([VIEWER.id, PAYER, 'user-3']));
    const tx = useTransaction(makeTx({ role: 'member' }));
    // The split's allocation restricts deletion, so it must be released first.
    tx.expense.findFirst.mockResolvedValue(freshShape([VIEWER.id, PAYER, 'user-3']));

    await editExpense(undefined, editForm([VIEWER.id, PAYER], { [PAYER]: '10.00' }));

    expect(tx.settlementAllocation.deleteMany).toHaveBeenCalledWith({
      where: { splitId: { in: ['split-3'] } },
    });
    expect(rebuildPairAllocations).not.toHaveBeenCalled();
  });

  it('resets the fallback payer self-share when the payer changes', async () => {
    fake.db.expense.findFirst.mockResolvedValue(groupExpense([VIEWER.id, PAYER, 'user-3']));
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.expense.findFirst.mockResolvedValue(freshShape([VIEWER.id, PAYER, 'user-3']));

    await editExpense(
      undefined,
      editForm([PAYER, 'user-3'], { [PAYER]: '0.00', 'user-3': '10.00' }, PAYER),
    );

    expect(resetPayerSelfSplit).toHaveBeenCalledWith(tx, 'expense-1', PAYER);
    // Group expenses stay out of the direct pair ledger.
    expect(rebuildPairAllocations).not.toHaveBeenCalled();
  });

  it('keeps a customized natural share and resets only the new payer projection', async () => {
    fake.db.expense.findFirst.mockResolvedValue(groupExpense([VIEWER.id, PAYER, 'user-3']));
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.expense.findFirst.mockResolvedValue(freshShape([VIEWER.id, PAYER, 'user-3']));

    await editExpense(
      undefined,
      editForm(
        [VIEWER.id, PAYER, 'user-3'],
        { [VIEWER.id]: '5.00', [PAYER]: '10.00', 'user-3': '15.00' },
        PAYER,
        '30.00',
      ),
    );

    expect(tx.expense.update).toHaveBeenCalledWith({
      where: { id: 'expense-1' },
      data: expect.objectContaining({ paidById: PAYER }),
    });
    // The submitted natural shares are written unchanged: the new payer keeps
    // their bill share instead of being flattened to 0.00.
    for (const [userId, amount] of [
      [VIEWER.id, '5.00'],
      [PAYER, '10.00'],
      ['user-3', '15.00'],
    ] as const) {
      expect(tx.expenseSplit.upsert).toHaveBeenCalledWith({
        where: { expenseId_userId: { expenseId: 'expense-1', userId } },
        create: { expenseId: 'expense-1', userId, amount: dec(amount) },
        update: { amount: dec(amount) },
      });
    }

    expect(resetPayerSelfSplit).toHaveBeenCalledWith(tx, 'expense-1', PAYER);
    expect(rebuildPairAllocations).not.toHaveBeenCalled();
  });

  it('does not rebuild pairs for a participant dropped by a concurrent edit', async () => {
    // The outer read saw user-3; the locked re-read no longer does.
    fake.db.expense.findFirst.mockResolvedValue(groupExpense([VIEWER.id, PAYER, 'user-3']));
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.expense.findFirst.mockResolvedValue(freshShape([VIEWER.id, PAYER]));

    await editExpense(undefined, editForm([VIEWER.id, PAYER], { [PAYER]: '10.00' }));

    expect(tx.settlementAllocation.deleteMany).not.toHaveBeenCalled();
    expect(rebuildPairAllocations).not.toHaveBeenCalled();
  });

  it('accepts a natural payer share on edit', async () => {
    fake.db.expense.findFirst.mockResolvedValue(groupExpense());
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.expense.findFirst.mockResolvedValue(freshShape());

    await editExpense(
      undefined,
      editForm([VIEWER.id, PAYER], { [VIEWER.id]: '4.00', [PAYER]: '6.00' }),
    );

    expect(tx.expenseSplit.upsert).toHaveBeenCalledWith({
      where: { expenseId_userId: { expenseId: 'expense-1', userId: VIEWER.id } },
      create: { expenseId: 'expense-1', userId: VIEWER.id, amount: dec(4) },
      update: { amount: dec(4) },
    });
    expect(tx.expenseSplit.upsert).toHaveBeenCalledWith({
      where: { expenseId_userId: { expenseId: 'expense-1', userId: PAYER } },
      create: { expenseId: 'expense-1', userId: PAYER, amount: dec(6) },
      update: { amount: dec(6) },
    });
    expect(rebuildPairAllocations).not.toHaveBeenCalled();
  });

  it('rejects a natural-share edit that does not add up to the total', async () => {
    fake.db.expense.findFirst.mockResolvedValue(groupExpense());
    useTransaction(makeTx({ role: 'member' }));

    await expect(
      editExpense(
        undefined,
        editForm([VIEWER.id, PAYER], { [VIEWER.id]: '4.00', [PAYER]: '5.00' }),
      ),
    ).resolves.toEqual({
      error: 'Splits must add up to 10.00. They total 9.00.',
    });
    expect(fake.db.$transaction).not.toHaveBeenCalled();
  });

  it('rejects an edit whose only participant is the payer', async () => {
    fake.db.expense.findFirst.mockResolvedValue(groupExpense());
    useTransaction(makeTx({ role: 'member' }));

    await expect(
      editExpense(undefined, editForm([VIEWER.id], { [VIEWER.id]: '10.00' })),
    ).resolves.toEqual({ error: 'Choose at least one person to split with.' });
    expect(fake.db.$transaction).not.toHaveBeenCalled();
  });

  it('rejects a payer outside the submitted participant set', async () => {
    fake.db.expense.findFirst.mockResolvedValue(groupExpense());
    useTransaction(makeTx({ role: 'member' }));

    await expect(editExpense(undefined, editForm([PAYER], { [PAYER]: '10.00' }))).resolves.toEqual({
      error: 'The payer must be part of this expense.',
    });
    expect(fake.db.$transaction).not.toHaveBeenCalled();
  });

  it('rejects an empty participant set', async () => {
    fake.db.expense.findFirst.mockResolvedValue(groupExpense());

    await expect(editExpense(undefined, editForm([]))).resolves.toEqual({
      error: 'Choose at least one person to include.',
    });
    expect(fake.db.$transaction).not.toHaveBeenCalled();
  });

  it('rejects duplicate participant ids', async () => {
    fake.db.expense.findFirst.mockResolvedValue(groupExpense());

    await expect(
      editExpense(undefined, editForm([VIEWER.id, PAYER, PAYER], { [PAYER]: '10.00' })),
    ).resolves.toEqual({ error: 'Each person can appear only once.' });
    expect(fake.db.$transaction).not.toHaveBeenCalled();
  });

  it('rejects a new participant who is not a group member', async () => {
    fake.db.expense.findFirst.mockResolvedValue(groupExpense());
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.expense.findFirst.mockResolvedValue(freshShape());
    tx.groupMember.findMany.mockResolvedValue([{ userId: VIEWER.id }, { userId: PAYER }]);

    await expect(
      editExpense(
        undefined,
        editForm([VIEWER.id, PAYER, 'stranger'], { [PAYER]: '6.00', stranger: '4.00' }),
      ),
    ).resolves.toEqual({
      error: 'Only group members can be added to this group expense.',
    });
    expect(tx.expense.update).not.toHaveBeenCalled();
    expect(tx.expenseSplit.upsert).not.toHaveBeenCalled();
  });

  it('rejects a new direct participant who is not a contact', async () => {
    fake.db.expense.findFirst.mockResolvedValue(directExpense());
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.expense.findFirst.mockResolvedValue(freshShape());
    tx.contact.findMany.mockResolvedValue([]);

    await expect(
      editExpense(
        undefined,
        editForm([VIEWER.id, PAYER, 'stranger'], { [PAYER]: '6.00', stranger: '4.00' }),
      ),
    ).resolves.toEqual({ error: 'You can only add people from your contacts.' });
    expect(tx.expense.update).not.toHaveBeenCalled();
  });

  it('adds a contact to a direct expense', async () => {
    fake.db.expense.findFirst.mockResolvedValue(directExpense());
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.expense.findFirst.mockResolvedValue(freshShape());
    tx.contact.findMany.mockResolvedValue([{ contactId: 'friend-1' }]);

    await editExpense(
      undefined,
      editForm([VIEWER.id, PAYER, 'friend-1'], { [PAYER]: '6.00', 'friend-1': '4.00' }),
    );

    expect(tx.expenseSplit.upsert).toHaveBeenCalledTimes(3);
    expect(rebuildPairAllocations).toHaveBeenCalledWith(tx, VIEWER.id, 'friend-1');
  });

  it('rejects splits that do not add up to the total', async () => {
    fake.db.expense.findFirst.mockResolvedValue(groupExpense());
    useTransaction(makeTx({ role: 'member' }));

    await expect(
      editExpense(undefined, editForm([VIEWER.id, PAYER], { [PAYER]: '9.00' })),
    ).resolves.toEqual({
      error: 'Splits must add up to 10.00. They total 9.00.',
    });
    expect(fake.db.$transaction).not.toHaveBeenCalled();
  });

  it('rejects an edit on an archived group before any write', async () => {
    fake.db.expense.findFirst.mockResolvedValue(groupExpense());
    const tx = useTransaction(makeTx({ role: 'member', archived: true }));

    await expect(
      editExpense(undefined, editForm([VIEWER.id, PAYER], { [PAYER]: '10.00' })),
    ).resolves.toEqual({
      error: 'This group is archived. Unarchive it to edit expenses.',
    });
    expect(tx.expense.update).not.toHaveBeenCalled();
    expect(tx.expenseSplit.upsert).not.toHaveBeenCalled();
  });
});

describe('settleExpense (member retention)', () => {
  it('lets a plain member settle their own direct share', async () => {
    fake.db.expense.findFirst.mockResolvedValue({
      groupId: null,
      paidById: PAYER,
      currency: 'HKD',
      splits: [{ id: 'split-1', userId: VIEWER.id, amount: dec(10), settledAmount: dec(0) }],
    });
    const tx = useTransaction(makeTx({ role: 'member' }));

    await expect(settleExpense(undefined, fd({ expenseId: 'expense-1' }))).resolves.toBeUndefined();

    expect(tx.settlement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        fromUserId: VIEWER.id,
        toUserId: PAYER,
        amount: dec(10),
        pinnedSplitId: 'split-1',
        groupId: null,
        createdById: VIEWER.id,
      }),
    });
    expect(rebuildPairAllocations).toHaveBeenCalledWith(tx, VIEWER.id, PAYER);
    expect(tx.ledgerEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'settlement.created' }),
    });
  });

  it('rejects a group expense before opening a transaction', async () => {
    fake.db.expense.findFirst.mockResolvedValue({
      groupId: GROUP,
      paidById: PAYER,
      currency: 'HKD',
      splits: [{ id: 'split-1', userId: VIEWER.id, amount: dec(10), settledAmount: dec(0) }],
    });
    const tx = useTransaction(makeTx({ role: 'member' }));

    await expect(settleExpense(undefined, fd({ expenseId: 'expense-1' }))).resolves.toEqual({
      error: 'Group expenses settle through the group plan.',
    });
    expect(fake.db.$transaction).not.toHaveBeenCalled();
    expect(tx.settlement.create).not.toHaveBeenCalled();
    expect(rebuildPairAllocations).not.toHaveBeenCalled();
  });

  it('refuses to settle a non-zero payer self-share', async () => {
    fake.db.expense.findFirst.mockResolvedValue({
      groupId: null,
      paidById: VIEWER.id,
      currency: 'HKD',
      splits: [{ id: 'split-1', userId: VIEWER.id, amount: dec(4), settledAmount: dec(0) }],
    });
    const tx = useTransaction(makeTx({ role: 'member' }));

    await expect(
      settleExpense(undefined, fd({ expenseId: 'expense-1', splitUserId: VIEWER.id })),
    ).resolves.toEqual({ error: 'Nothing to settle on this expense.' });
    expect(fake.db.$transaction).not.toHaveBeenCalled();
    expect(tx.settlement.create).not.toHaveBeenCalled();
  });

  it.each([VIEWER.id, 'user-3'])(
    'refuses to settle when a concurrent edit moved the payer to %s',
    async (freshPayerId) => {
      // Outer read: PAYER is the creditor and VIEWER owes split-1. After the
      // lock the expense pays VIEWER (so the tapped split is now a self-share)
      // or a third party (so the pair the payment would target is stale).
      fake.db.expense.findFirst.mockResolvedValue({
        groupId: null,
        paidById: PAYER,
        currency: 'HKD',
        splits: [{ id: 'split-1', userId: VIEWER.id, amount: dec(10), settledAmount: dec(0) }],
      });
      const tx = useTransaction(makeTx({ role: 'member' }));
      tx.expenseSplit.findUnique.mockResolvedValue({
        amount: dec(10),
        settledAmount: dec(0),
        expense: { paidById: freshPayerId },
      });

      await expect(settleExpense(undefined, fd({ expenseId: 'expense-1' }))).resolves.toEqual({
        error: 'Nothing to settle on this expense.',
      });
      expect(tx.settlement.create).not.toHaveBeenCalled();
      expect(tx.ledgerEvent.create).not.toHaveBeenCalled();
      expect(rebuildPairAllocations).not.toHaveBeenCalled();
    },
  );
});

describe('unsettleExpense (member retention)', () => {
  it('rejects a group expense before opening a transaction', async () => {
    fake.db.expense.findFirst.mockResolvedValue({
      groupId: GROUP,
      paidById: PAYER,
      splits: [{ id: 'split-1', userId: VIEWER.id }],
    });
    const tx = useTransaction(makeTx({ role: 'member' }));

    await expect(unsettleExpense(undefined, fd({ expenseId: 'expense-1' }))).resolves.toEqual({
      error: 'Group expenses settle through the group plan.',
    });
    expect(fake.db.$transaction).not.toHaveBeenCalled();
    expect(tx.settlement.update).not.toHaveBeenCalled();
    expect(rebuildPairAllocations).not.toHaveBeenCalled();
  });

  it('lets a plain member reverse the payment on their share', async () => {
    fake.db.expense.findFirst.mockResolvedValue({
      groupId: null,
      paidById: PAYER,
      splits: [{ id: 'split-1', userId: VIEWER.id }],
    });
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.expenseSplit.findUnique
      .mockResolvedValueOnce({
        amount: dec(10),
        settledAmount: dec(10),
        expense: { paidById: PAYER },
      })
      .mockResolvedValueOnce({
        amount: dec(10),
        settledAmount: dec(0),
        expense: { paidById: PAYER },
      });
    tx.settlementAllocation.findMany
      .mockResolvedValueOnce([{ settlementId: 'settlement-1' }])
      .mockResolvedValueOnce([{ settlementId: 'settlement-1', splitId: 'split-1' }]);
    tx.settlement.findMany.mockResolvedValue([
      settlementRow({
        id: 'settlement-1',
        fromUserId: VIEWER.id,
        toUserId: PAYER,
        pinnedSplitId: 'split-1',
      }),
    ]);
    tx.expenseSplit.findMany.mockResolvedValue([{ expense: { groupId: GROUP } }]);

    const result = await unsettleExpense(undefined, fd({ expenseId: 'expense-1' }));

    expect(result).toMatchObject({ ok: true, settlementsClosed: 1 });
    expect(tx.settlement.update).toHaveBeenCalledWith({
      where: { id: 'settlement-1' },
      data: { deletedAt: expect.any(Date) },
    });
    expect(tx.ledgerEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'settlement.deleted' }),
    });
    expect(rebuildPairAllocations).toHaveBeenCalledWith(tx, PAYER, VIEWER.id);
  });

  it('refuses to un-settle a non-zero payer self-share', async () => {
    fake.db.expense.findFirst.mockResolvedValue({
      groupId: null,
      paidById: VIEWER.id,
      splits: [{ id: 'split-1', userId: VIEWER.id }],
    });
    const tx = useTransaction(makeTx({ role: 'member' }));
    // If the self-share guard were missing, these rows would close a settlement.
    tx.expenseSplit.findUnique.mockResolvedValue({ amount: dec(4), settledAmount: dec(4) });
    tx.settlementAllocation.findMany
      .mockResolvedValueOnce([{ settlementId: 'settlement-1' }])
      .mockResolvedValueOnce([{ settlementId: 'settlement-1', splitId: 'split-1' }]);
    tx.settlement.findMany.mockResolvedValue([settlementRow()]);
    tx.expenseSplit.findMany.mockResolvedValue([{ expense: { groupId: GROUP } }]);

    await expect(
      unsettleExpense(undefined, fd({ expenseId: 'expense-1', splitUserId: VIEWER.id })),
    ).resolves.toEqual({ error: 'Nothing to un-settle on this expense.' });
    expect(fake.db.$transaction).not.toHaveBeenCalled();
    expect(tx.settlement.update).not.toHaveBeenCalled();
  });

  it.each([VIEWER.id, 'user-3'])(
    'refuses to un-settle when a concurrent edit moved the payer to %s',
    async (freshPayerId) => {
      fake.db.expense.findFirst.mockResolvedValue({
        groupId: null,
        paidById: PAYER,
        splits: [{ id: 'split-1', userId: VIEWER.id }],
      });
      const tx = useTransaction(makeTx({ role: 'member' }));
      tx.expenseSplit.findUnique.mockResolvedValue({
        amount: dec(10),
        settledAmount: dec(10),
        expense: { paidById: freshPayerId },
      });
      tx.settlementAllocation.findMany.mockResolvedValueOnce([{ settlementId: 'settlement-1' }]);
      tx.settlement.findMany.mockResolvedValue([settlementRow()]);

      await expect(unsettleExpense(undefined, fd({ expenseId: 'expense-1' }))).resolves.toEqual({
        error: 'Nothing to un-settle on this expense.',
      });
      expect(tx.settlement.update).not.toHaveBeenCalled();
      expect(tx.ledgerEvent.create).not.toHaveBeenCalled();
      expect(rebuildPairAllocations).not.toHaveBeenCalled();
    },
  );
});

describe('settleAll (member retention)', () => {
  it('lets a plain member settle every outstanding share', async () => {
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.expenseSplit.findMany.mockResolvedValue([
      {
        id: 'split-1',
        amount: dec(10),
        settledAmount: dec(0),
        expense: {
          paidById: PAYER,
          currency: 'HKD',
          occurredAt: new Date('2026-01-15T00:00:00.000Z'),
          createdAt: new Date('2026-01-15T00:00:00.000Z'),
        },
      },
    ]);

    await expect(settleAll()).resolves.toEqual({ ok: true, skippedGroupNames: [] });

    expect(tx.settlement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        fromUserId: VIEWER.id,
        toUserId: PAYER,
        amount: dec(10),
        currency: 'HKD',
        pinnedSplitId: null,
        groupId: null,
        createdById: VIEWER.id,
      }),
    });
    expect(rebuildPairAllocations).toHaveBeenCalledWith(tx, VIEWER.id, PAYER);
    // A self-share can never reach `groupSettleAllTargets`: only expenses paid
    // by someone else are read, so the viewer is always the debtor.
    expect(tx.expenseSplit.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: VIEWER.id,
          expense: expect.objectContaining({
            paidById: { not: VIEWER.id },
            groupId: null,
          }),
        }),
      }),
    );
    expect(tx.settlement.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ groupId: null, fromUserId: VIEWER.id }),
      }),
    );
  });

  it('writes group plan settlements tagged with groupId and no pin', async () => {
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.$queryRaw.mockResolvedValue([{ id: GROUP }]);
    tx.group.findFirst.mockResolvedValue(
      ledgerGroup({
        expenses: [
          ledgerExpense(PAYER, [
            { userId: PAYER, amount: dec(4) },
            { userId: VIEWER.id, amount: dec(10) },
          ]),
        ],
      }),
    );

    await expect(settleAll()).resolves.toEqual({ ok: true, skippedGroupNames: [] });

    expect(tx.settlement.create).toHaveBeenCalledTimes(1);
    expect(tx.settlement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        fromUserId: VIEWER.id,
        toUserId: PAYER,
        amount: dec(10),
        currency: 'HKD',
        pinnedSplitId: null,
        groupId: GROUP,
        createdById: VIEWER.id,
      }),
    });
    expect(rebuildPairAllocations).not.toHaveBeenCalled();
  });

  it('settles converted group rows in the group shared currency', async () => {
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.$queryRaw.mockResolvedValue([{ id: GROUP }]);
    tx.group.findFirst.mockResolvedValue(
      ledgerGroup({
        sharedCurrency: 'USD',
        expenses: [
          {
            ...ledgerExpense(PAYER, [
              { userId: PAYER, amount: dec(40) },
              { userId: VIEWER.id, amount: dec(60) },
            ]),
            currency: 'HKD',
            rate: '0.13',
            rateToCurrency: 'USD',
          },
        ],
      }),
    );

    await settleAll();

    expect(tx.settlement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        fromUserId: VIEWER.id,
        toUserId: PAYER,
        amount: dec('7.8'),
        currency: 'USD',
        groupId: GROUP,
        pinnedSplitId: null,
      }),
    });
  });

  it('skips unconvertible groups and reports their names', async () => {
    vi.mocked(fetchExchangeRateServer).mockResolvedValue({ error: 'offline' });
    const group = ledgerGroup({
      sharedCurrency: 'USD',
      expenses: [
        {
          ...ledgerExpense(PAYER, [
            { userId: PAYER, amount: dec(4) },
            { userId: VIEWER.id, amount: dec(6) },
          ]),
          currency: 'HKD',
        },
      ],
    });
    fake.db.group.findMany.mockResolvedValue([group]);
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.$queryRaw.mockResolvedValue([{ id: GROUP }]);
    tx.group.findFirst.mockResolvedValue(group);

    await expect(settleAll()).resolves.toEqual({ ok: true, skippedGroupNames: ['Trip'] });
    expect(fetchExchangeRateServer).toHaveBeenCalledWith('HKD', 'USD');
    expect(tx.settlement.create).not.toHaveBeenCalled();
  });

  it('prefetches group fallback rates before the locked transaction', async () => {
    vi.mocked(fetchExchangeRateServer).mockResolvedValue({ rate: 0.13 });
    const group = ledgerGroup({
      sharedCurrency: 'USD',
      expenses: [
        {
          ...ledgerExpense(PAYER, [
            { userId: PAYER, amount: dec(40) },
            { userId: VIEWER.id, amount: dec(60) },
          ]),
          currency: 'HKD',
        },
      ],
    });
    fake.db.group.findMany.mockResolvedValue([group]);
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.$queryRaw.mockResolvedValue([{ id: GROUP }]);
    tx.group.findFirst.mockResolvedValue(group);

    await expect(settleAll()).resolves.toEqual({ ok: true, skippedGroupNames: [] });
    expect(fetchExchangeRateServer).toHaveBeenCalledWith('HKD', 'USD');
    expect(vi.mocked(fetchExchangeRateServer).mock.invocationCallOrder[0]).toBeLessThan(
      fake.db.$transaction.mock.invocationCallOrder[0],
    );
    expect(tx.settlement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        amount: dec('7.8'),
        currency: 'USD',
        groupId: GROUP,
      }),
    });
  });

  it('records both direct and group settlements, then writes nothing on a second run', async () => {
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.$queryRaw.mockResolvedValue([{ id: GROUP }]);
    tx.group.findFirst
      .mockResolvedValueOnce(
        ledgerGroup({
          expenses: [
            ledgerExpense(PAYER, [
              { userId: PAYER, amount: dec(4) },
              { userId: VIEWER.id, amount: dec(10) },
            ]),
          ],
        }),
      )
      .mockResolvedValueOnce(ledgerGroup());
    tx.expenseSplit.findMany
      .mockResolvedValueOnce([
        {
          id: 'split-1',
          amount: dec(5),
          settledAmount: dec(0),
          expense: {
            paidById: 'user-3',
            currency: 'HKD',
            occurredAt: new Date('2026-01-15T00:00:00.000Z'),
            createdAt: new Date('2026-01-15T00:00:00.000Z'),
          },
        },
      ])
      .mockResolvedValue([]);

    await settleAll();

    expect(tx.settlement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        fromUserId: VIEWER.id,
        toUserId: PAYER,
        amount: dec(10),
        groupId: GROUP,
        pinnedSplitId: null,
      }),
    });
    expect(tx.settlement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        fromUserId: VIEWER.id,
        toUserId: 'user-3',
        amount: dec(5),
        groupId: null,
        pinnedSplitId: null,
      }),
    });

    tx.settlement.create.mockClear();
    await settleAll();
    expect(tx.settlement.create).not.toHaveBeenCalled();
  });
});

describe('settleGroupTransfer', () => {
  const form = (overrides: Record<string, string> = {}) =>
    fd({
      groupId: GROUP,
      debtorId: VIEWER.id,
      creditorId: PAYER,
      currency: 'HKD',
      ...overrides,
    });

  it('lets the debtor record the transfer from the fresh plan amount', async () => {
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.settlement.create.mockResolvedValue(settlementRow({ groupId: GROUP }));
    tx.group.findFirst.mockResolvedValue(
      ledgerGroup({
        expenses: [
          ledgerExpense(PAYER, [
            { userId: PAYER, amount: dec(4) },
            { userId: VIEWER.id, amount: dec(10) },
          ]),
        ],
      }),
    );

    await expect(settleGroupTransfer(undefined, form({ note: ' cash ' }))).resolves.toEqual({
      ok: true,
    });

    expect(tx.settlement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        fromUserId: VIEWER.id,
        toUserId: PAYER,
        amount: dec(10),
        currency: 'HKD',
        pinnedSplitId: null,
        groupId: GROUP,
        note: 'cash',
        requestId: null,
        createdById: VIEWER.id,
      }),
    });
    expect(tx.ledgerEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'settlement.created',
        entity: 'Settlement',
        after: expect.objectContaining({ groupId: GROUP }),
      }),
    });
    expect(rebuildPairAllocations).not.toHaveBeenCalled();
  });

  it('lets the creditor mark the transfer received', async () => {
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.group.findFirst.mockResolvedValue(
      ledgerGroup({
        expenses: [
          ledgerExpense(VIEWER.id, [
            { userId: VIEWER.id, amount: dec(4) },
            { userId: PAYER, amount: dec(10) },
          ]),
        ],
      }),
    );

    await expect(
      settleGroupTransfer(undefined, form({ debtorId: PAYER, creditorId: VIEWER.id })),
    ).resolves.toEqual({ ok: true });

    expect(tx.settlement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        fromUserId: PAYER,
        toUserId: VIEWER.id,
        amount: dec(10),
        groupId: GROUP,
        createdById: VIEWER.id,
      }),
    });
  });

  it('allows settling in an archived group', async () => {
    const tx = useTransaction(makeTx({ role: 'member', archived: true }));
    tx.group.findFirst.mockResolvedValue(
      ledgerGroup({
        expenses: [
          ledgerExpense(PAYER, [
            { userId: PAYER, amount: dec(4) },
            { userId: VIEWER.id, amount: dec(10) },
          ]),
        ],
      }),
    );

    await expect(settleGroupTransfer(undefined, form())).resolves.toEqual({ ok: true });
    expect(tx.settlement.create).toHaveBeenCalled();
  });

  it('settles the converted canonical row in the group shared currency', async () => {
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.group.findFirst.mockResolvedValue(
      ledgerGroup({
        sharedCurrency: 'USD',
        expenses: [
          {
            ...ledgerExpense(PAYER, [
              { userId: PAYER, amount: dec(40) },
              { userId: VIEWER.id, amount: dec(60) },
            ]),
            currency: 'HKD',
            rate: '0.13',
            rateToCurrency: 'USD',
          },
        ],
      }),
    );

    await expect(settleGroupTransfer(undefined, form({ currency: 'USD' }))).resolves.toEqual({
      ok: true,
    });
    expect(tx.settlement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        fromUserId: VIEWER.id,
        toUserId: PAYER,
        amount: dec('7.8'),
        currency: 'USD',
        groupId: GROUP,
      }),
    });
  });

  it('rejects a native read-only row in another currency', async () => {
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.group.findFirst.mockResolvedValue(
      ledgerGroup({
        sharedCurrency: 'USD',
        expenses: [
          {
            ...ledgerExpense(PAYER, [
              { userId: PAYER, amount: dec(40) },
              { userId: VIEWER.id, amount: dec(60) },
            ]),
            currency: 'HKD',
            rate: '0.13',
            rateToCurrency: 'USD',
          },
        ],
      }),
    );

    await expect(settleGroupTransfer(undefined, form({ currency: 'HKD' }))).resolves.toEqual({
      error: 'Settle in the group shared currency.',
    });
    expect(tx.settlement.create).not.toHaveBeenCalled();
  });

  it('rejects settling when a conversion rate is missing', async () => {
    vi.mocked(fetchExchangeRateServer).mockResolvedValue({ error: 'offline' });
    const group = ledgerGroup({
      sharedCurrency: 'USD',
      expenses: [
        {
          ...ledgerExpense(PAYER, [
            { userId: PAYER, amount: dec(40) },
            { userId: VIEWER.id, amount: dec(60) },
          ]),
          currency: 'HKD',
        },
      ],
    });
    fake.db.group.findFirst.mockResolvedValue(group);
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.group.findFirst.mockResolvedValue(group);

    await expect(settleGroupTransfer(undefined, form({ currency: 'USD' }))).resolves.toEqual({
      error: 'Converted plan unavailable — missing rate for HKD.',
    });
    expect(fetchExchangeRateServer).toHaveBeenCalledWith('HKD', 'USD');
    expect(vi.mocked(fetchExchangeRateServer).mock.invocationCallOrder[0]).toBeLessThan(
      fake.db.$transaction.mock.invocationCallOrder[0],
    );
    expect(tx.settlement.create).not.toHaveBeenCalled();
  });

  it('prefetches fallback rates before locking the group', async () => {
    vi.mocked(fetchExchangeRateServer).mockResolvedValue({ rate: 0.13 });
    const group = ledgerGroup({
      sharedCurrency: 'USD',
      expenses: [
        {
          ...ledgerExpense(PAYER, [
            { userId: PAYER, amount: dec(40) },
            { userId: VIEWER.id, amount: dec(60) },
          ]),
          currency: 'HKD',
        },
      ],
    });
    fake.db.group.findFirst.mockResolvedValue(group);
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.group.findFirst.mockResolvedValue(group);

    await expect(settleGroupTransfer(undefined, form({ currency: 'USD' }))).resolves.toEqual({
      ok: true,
    });
    expect(fetchExchangeRateServer).toHaveBeenCalledWith('HKD', 'USD');
    expect(vi.mocked(fetchExchangeRateServer).mock.invocationCallOrder[0]).toBeLessThan(
      fake.db.$transaction.mock.invocationCallOrder[0],
    );
    expect(tx.settlement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        amount: dec('7.8'),
        currency: 'USD',
        groupId: GROUP,
      }),
    });
  });

  it('treats a currency absent from prefetched rates as unavailable without fetching inside the transaction', async () => {
    fake.db.group.findFirst.mockResolvedValue(ledgerGroup({ sharedCurrency: 'USD' }));
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.group.findFirst.mockResolvedValue(
      ledgerGroup({
        sharedCurrency: 'USD',
        expenses: [
          {
            ...ledgerExpense(PAYER, [
              { userId: PAYER, amount: dec(40) },
              { userId: VIEWER.id, amount: dec(60) },
            ]),
            currency: 'HKD',
          },
        ],
      }),
    );

    await expect(settleGroupTransfer(undefined, form({ currency: 'USD' }))).resolves.toEqual({
      error: 'Converted plan unavailable — missing rate for HKD.',
    });
    expect(fetchExchangeRateServer).not.toHaveBeenCalled();
    expect(tx.settlement.create).not.toHaveBeenCalled();
  });

  it('rejects settling while a legacy non-shared group payment exists without fetching rates', async () => {
    const group = ledgerGroup({
      sharedCurrency: 'USD',
      expenses: [
        {
          ...ledgerExpense(PAYER, [
            { userId: PAYER, amount: dec(40) },
            { userId: VIEWER.id, amount: dec(60) },
          ]),
          currency: 'USD',
        },
      ],
      settlements: [
        {
          id: 'legacy-payment',
          fromUserId: VIEWER.id,
          toUserId: PAYER,
          amount: dec(1),
          currency: 'HKD',
          occurredAt: new Date('2026-01-15T00:00:00.000Z'),
          note: null,
        },
      ],
    });
    fake.db.group.findFirst.mockResolvedValue(group);
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.group.findFirst.mockResolvedValue(group);

    await expect(settleGroupTransfer(undefined, form({ currency: 'USD' }))).resolves.toEqual({
      error: 'Converted plan unavailable — clear legacy group payments in another currency first.',
    });
    expect(fetchExchangeRateServer).not.toHaveBeenCalled();
    expect(tx.settlement.create).not.toHaveBeenCalled();
  });

  it('lets an unrelated group member record a payment between others', async () => {
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.settlement.create.mockResolvedValue(settlementRow({ groupId: GROUP }));
    tx.group.findFirst.mockResolvedValue(
      ledgerGroup({
        members: [
          { userId: VIEWER.id, user: { name: 'Owner' } },
          { userId: PAYER, user: { name: 'Partner' } },
          { userId: 'user-3', user: { name: 'Third' } },
        ],
        expenses: [
          ledgerExpense(PAYER, [
            { userId: PAYER, amount: dec(4) },
            { userId: 'user-3', amount: dec(10) },
          ]),
        ],
      }),
    );

    await expect(
      settleGroupTransfer(undefined, form({ debtorId: 'user-3', creditorId: PAYER })),
    ).resolves.toEqual({ ok: true });
    expect(tx.settlement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        fromUserId: 'user-3',
        toUserId: PAYER,
        amount: dec(10),
        currency: 'HKD',
        groupId: GROUP,
        createdById: VIEWER.id,
      }),
    });
    expect(tx.ledgerEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId: VIEWER.id,
        action: 'settlement.created',
      }),
    });
  });

  it('rejects a non-member before loading the ledger', async () => {
    const tx = useTransaction(makeTx({ role: null }));

    await expect(settleGroupTransfer(undefined, form())).resolves.toEqual({
      error: 'Group not found.',
    });
    expect(tx.group.findFirst).not.toHaveBeenCalled();
    expect(tx.settlement.create).not.toHaveBeenCalled();
  });

  it('returns nothing-to-settle when the plan row is gone and writes nothing', async () => {
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.group.findFirst.mockResolvedValue(ledgerGroup());

    await expect(settleGroupTransfer(undefined, form())).resolves.toEqual({
      error: 'Nothing to settle there.',
    });
    expect(tx.settlement.create).not.toHaveBeenCalled();
    expect(tx.ledgerEvent.create).not.toHaveBeenCalled();
  });

  it('a double tap queues on the group lock and the second sees a square plan', async () => {
    const membership = { id: 'membership-1', role: 'member' };
    const tx = useTransaction(
      makeTx({ role: 'member', membershipLookups: [membership, membership] }),
    );
    tx.group.findFirst
      .mockResolvedValueOnce(
        ledgerGroup({
          expenses: [
            ledgerExpense(PAYER, [
              { userId: PAYER, amount: dec(4) },
              { userId: VIEWER.id, amount: dec(10) },
            ]),
          ],
        }),
      )
      .mockResolvedValueOnce(ledgerGroup());

    await expect(settleGroupTransfer(undefined, form())).resolves.toEqual({ ok: true });
    await expect(settleGroupTransfer(undefined, form())).resolves.toEqual({
      error: 'Nothing to settle there.',
    });
    expect(tx.settlement.create).toHaveBeenCalledTimes(1);
  });

  it('rejects missing fields before opening a transaction', async () => {
    await expect(settleGroupTransfer(undefined, fd({}))).resolves.toEqual({
      error: 'Group not found.',
    });
    await expect(settleGroupTransfer(undefined, fd({ groupId: GROUP }))).resolves.toEqual({
      error: 'Nothing to settle there.',
    });
    expect(fake.db.$transaction).not.toHaveBeenCalled();
  });
});

describe('group settlement edit/delete', () => {
  it('edits a group payment without rebuilding direct pairs', async () => {
    fake.db.settlement.findFirst.mockResolvedValue(settlementRow({ groupId: GROUP }));
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.settlement.update.mockResolvedValue(
      settlementRow({ groupId: GROUP, amount: dec(12), note: 'edited' }),
    );

    await expect(
      editSettlement(
        undefined,
        fd({ settlementId: 'settlement-1', amount: '12.00', occurredAt: '2026-01-15' }),
      ),
    ).resolves.toEqual({ ok: true });

    expect(tx.settlement.update).toHaveBeenCalledWith({
      where: { id: 'settlement-1' },
      data: expect.objectContaining({ amount: dec(12) }),
    });
    expect(tx.ledgerEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'settlement.updated',
        after: expect.objectContaining({ groupId: GROUP }),
      }),
    });
    expect(rebuildPairAllocations).not.toHaveBeenCalled();
  });

  it('lets the creator edit a group payment between other members', async () => {
    fake.db.settlement.findFirst.mockResolvedValue(
      settlementRow({
        groupId: GROUP,
        fromUserId: PAYER,
        toUserId: 'user-3',
        createdById: VIEWER.id,
      }),
    );
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.settlement.update.mockResolvedValue(
      settlementRow({ groupId: GROUP, fromUserId: PAYER, toUserId: 'user-3', amount: dec(12) }),
    );

    await expect(
      editSettlement(
        undefined,
        fd({ settlementId: 'settlement-1', amount: '12.00', occurredAt: '2026-01-15' }),
      ),
    ).resolves.toEqual({ ok: true });
    expect(fake.db.settlement.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [
            { fromUserId: VIEWER.id },
            { toUserId: VIEWER.id },
            { groupId: { not: null }, createdById: VIEWER.id },
          ],
        }),
      }),
    );
  });

  it('still rebuilds direct pairs when editing a direct payment', async () => {
    fake.db.settlement.findFirst.mockResolvedValue(settlementRow({ groupId: null }));
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.settlement.update.mockResolvedValue(settlementRow({ amount: dec(12) }));

    await editSettlement(
      undefined,
      fd({ settlementId: 'settlement-1', amount: '12.00', occurredAt: '2026-01-15' }),
    );

    expect(rebuildPairAllocations).toHaveBeenCalledWith(tx, VIEWER.id, PAYER);
  });

  it('soft-deletes a group payment without rebuilding direct pairs', async () => {
    fake.db.settlement.findFirst.mockResolvedValue(settlementRow({ groupId: GROUP }));
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.settlement.update.mockResolvedValue(
      settlementRow({ groupId: GROUP, deletedAt: new Date() }),
    );

    await expect(
      deleteSettlement(undefined, fd({ settlementId: 'settlement-1' })),
    ).resolves.toEqual({ ok: true });

    expect(tx.settlement.update).toHaveBeenCalledWith({
      where: { id: 'settlement-1' },
      data: { deletedAt: expect.any(Date) },
    });
    expect(tx.ledgerEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'settlement.deleted',
        after: expect.objectContaining({ groupId: GROUP }),
      }),
    });
    expect(rebuildPairAllocations).not.toHaveBeenCalled();
  });
});

describe('recordSettlement pin validation', () => {
  it('rejects pinning a group-expense split', async () => {
    fake.db.user.findFirst.mockResolvedValue({ id: PAYER });
    fake.db.expenseSplit.findFirst.mockResolvedValue(null);

    await expect(
      recordSettlement(
        undefined,
        fd({
          toId: PAYER,
          amount: '10.00',
          currency: 'HKD',
          occurredAt: '2026-01-15',
          splitId: 'split-1',
        }),
      ),
    ).resolves.toEqual({ error: 'Expense not found.' });

    expect(fake.db.expenseSplit.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'split-1',
          expense: expect.objectContaining({ groupId: null }),
        }),
      }),
    );
    expect(fake.db.$transaction).not.toHaveBeenCalled();
  });
});
