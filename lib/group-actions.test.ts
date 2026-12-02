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
    group: { create: vi.fn(), update: vi.fn(), findFirst: vi.fn() },
    user: { findUnique: vi.fn() },
    expense: { findFirst: vi.fn() },
  };
  return { db };
});

vi.mock('@/lib/db', () => ({ default: fake.db }));
vi.mock('@/lib/auth', () => ({ getCurrentUser: vi.fn() }));
vi.mock('@/lib/invites', () => ({ resolveInvitesForEmail: vi.fn() }));
vi.mock('@/lib/settlements', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/settlements')>();
  return { ...actual, rebuildPairAllocations: vi.fn() };
});
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('next/headers', () => ({ cookies: vi.fn(), headers: vi.fn() }));

import { getCurrentUser } from '@/lib/auth';
import { Prisma } from '@/lib/generated/prisma/client';
import { rebuildPairAllocations } from '@/lib/settlements';
import {
  archiveGroup,
  cancelInvite,
  createExpense,
  createGroup,
  deleteExpense,
  deleteGroup,
  editExpense,
  inviteToGroup,
  renameGroup,
  settleAll,
  settleExpense,
  transferGroupOwnership,
  unarchiveGroup,
  unsettleExpense,
} from '@/app/(app)/actions';

const GROUP = 'group-1';
const VIEWER = { id: 'user-1', email: 'owner@example.com', user_metadata: { name: 'Owner' } };
const PAYER = 'user-2';
const dec = (value: string | number) => new Prisma.Decimal(value);

type Tx = {
  $queryRaw: ReturnType<typeof vi.fn>;
  group: { update: ReturnType<typeof vi.fn> };
  groupMember: {
    findFirst: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
  };
  expense: {
    findMany: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
  expenseSplit: {
    findUnique: ReturnType<typeof vi.fn>;
    findMany: ReturnType<typeof vi.fn>;
    upsert: ReturnType<typeof vi.fn>;
  };
  settlement: {
    create: ReturnType<typeof vi.fn>;
    findMany: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
  settlementAllocation: { findMany: ReturnType<typeof vi.fn> };
  ledgerEvent: { create: ReturnType<typeof vi.fn> };
  groupInvite: {
    findFirst: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    deleteMany: ReturnType<typeof vi.fn>;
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
    deletedAt: null as Date | null,
    ...overrides,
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
    group: { update: vi.fn().mockResolvedValue({}) },
    groupMember: {
      findFirst: vi.fn(async () => membershipLookups[lookup++] ?? null),
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    expense: {
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({ id: 'expense-1', paidById: 'user-1', splits: [] }),
      update: vi.fn().mockResolvedValue({}),
    },
    expenseSplit: {
      findUnique: vi.fn().mockResolvedValue({ amount: dec(10), settledAmount: dec(0) }),
      findMany: vi.fn().mockResolvedValue([]),
      upsert: vi.fn().mockResolvedValue({}),
    },
    settlement: {
      create: vi.fn().mockResolvedValue(settlementRow()),
      findMany: vi.fn().mockResolvedValue([]),
      update: vi.fn().mockResolvedValue(settlementRow({ deletedAt: new Date() })),
    },
    settlementAllocation: { findMany: vi.fn().mockResolvedValue([]) },
    ledgerEvent: { create: vi.fn().mockResolvedValue({}) },
    groupInvite: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({}),
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };
}

function useTransaction(tx: Tx) {
  fake.db.$transaction.mockImplementation(async (fn: (client: Tx) => unknown) => fn(tx));
  return tx;
}

function fd(entries: Record<string, string>): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries(entries)) form.set(key, value);
  return form;
}

beforeEach(() => {
  vi.clearAllMocks();
  // clearAllMocks keeps implementations; reset the per-test reads so a stubbed
  // expense/group cannot leak into the next case.
  fake.db.expense.findFirst.mockReset();
  fake.db.group.findFirst.mockReset();
  fake.db.user.findUnique.mockReset();
  vi.mocked(getCurrentUser).mockResolvedValue(VIEWER);
  fake.db.group.create.mockResolvedValue({ id: GROUP });
});

describe('createGroup', () => {
  it('creates the owner membership for the creator', async () => {
    await createGroup(undefined, fd({ name: 'Trip', description: 'Tokyo' }));

    expect(fake.db.group.create).toHaveBeenCalledWith({
      data: {
        name: 'Trip',
        description: 'Tokyo',
        members: { create: { userId: VIEWER.id, role: 'owner' } },
      },
    });
  });
});

describe('createExpense (member retention)', () => {
  it('lets a plain member add a group expense', async () => {
    fake.db.group.findFirst.mockResolvedValue({
      id: GROUP,
      members: [{ userId: VIEWER.id }, { userId: 'user-2' }],
    });
    fake.db.user.findUnique.mockResolvedValue({ currency: 'HKD' });

    const tx = useTransaction(makeTx({ role: 'member' }));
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
    expect(rebuildPairAllocations).toHaveBeenCalledWith(tx, VIEWER.id, 'user-2');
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

    await expect(deleteGroup(undefined, form())).resolves.toBeUndefined();
    expect(tx.group.update).toHaveBeenCalledWith({
      where: { id: GROUP },
      data: { deletedAt: expect.any(Date) },
    });
  });

  it.each(['member', 'admin', ''])('rejects role %j before reading expenses', async (role) => {
    const tx = useTransaction(makeTx({ role }));

    await expect(deleteGroup(undefined, form())).resolves.toEqual({
      error: 'Only the group owner can delete this group.',
    });
    expect(tx.expense.findMany).not.toHaveBeenCalled();
    expect(tx.group.update).not.toHaveBeenCalled();
  });

  it('rejects a non-member before reading expenses', async () => {
    const tx = useTransaction(makeTx({ role: null }));

    await expect(deleteGroup(undefined, form())).resolves.toEqual({ error: 'Group not found.' });
    expect(tx.expense.findMany).not.toHaveBeenCalled();
    expect(tx.group.update).not.toHaveBeenCalled();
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

    await expect(inviteToGroup(undefined, form())).resolves.toBeUndefined();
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
    expect(rebuildPairAllocations).toHaveBeenCalledWith(tx, PAYER, VIEWER.id);
  });
});

describe('editExpense (member retention)', () => {
  it('lets a plain member edit splits on a group expense', async () => {
    fake.db.expense.findFirst.mockResolvedValue({
      groupId: GROUP,
      paidById: VIEWER.id,
      splits: [{ userId: VIEWER.id }, { userId: PAYER }],
    });
    const tx = useTransaction(makeTx({ role: 'member' }));

    await editExpense(
      undefined,
      fd({
        expenseId: 'expense-1',
        amount: '10.00',
        paidById: VIEWER.id,
        occurredAt: '2026-01-15',
        [`amount_${VIEWER.id}`]: '0.00',
        [`amount_${PAYER}`]: '10.00',
      }),
    );

    expect(tx.expense.update).toHaveBeenCalledWith({
      where: { id: 'expense-1' },
      data: expect.objectContaining({ paidById: VIEWER.id }),
    });
    expect(tx.expenseSplit.upsert).toHaveBeenCalledTimes(2);
    expect(rebuildPairAllocations).toHaveBeenCalledWith(tx, VIEWER.id, PAYER);
  });
});

describe('settleExpense (member retention)', () => {
  it('lets a plain member settle their own share', async () => {
    fake.db.expense.findFirst.mockResolvedValue({
      groupId: GROUP,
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
        groupId: GROUP,
        createdById: VIEWER.id,
      }),
    });
    expect(rebuildPairAllocations).toHaveBeenCalledWith(tx, VIEWER.id, PAYER);
    expect(tx.ledgerEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'settlement.created' }),
    });
  });
});

describe('unsettleExpense (member retention)', () => {
  it('lets a plain member reverse the payment on their share', async () => {
    fake.db.expense.findFirst.mockResolvedValue({
      paidById: PAYER,
      splits: [{ id: 'split-1', userId: VIEWER.id }],
    });
    const tx = useTransaction(makeTx({ role: 'member' }));
    tx.expenseSplit.findUnique
      .mockResolvedValueOnce({ amount: dec(10), settledAmount: dec(10) })
      .mockResolvedValueOnce({ amount: dec(10), settledAmount: dec(0) });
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

    await expect(settleAll()).resolves.toBeUndefined();

    expect(tx.settlement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        fromUserId: VIEWER.id,
        toUserId: PAYER,
        amount: dec(10),
        currency: 'HKD',
        pinnedSplitId: null,
        createdById: VIEWER.id,
      }),
    });
    expect(rebuildPairAllocations).toHaveBeenCalledWith(tx, VIEWER.id, PAYER);
  });
});
