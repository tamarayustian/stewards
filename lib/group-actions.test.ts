import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Action-level authorization coverage for the owner-only group actions.
 *
 * `app/(app)/actions.ts` is a server-action module, so everything it touches at
 * import time (auth, the database, Next request APIs) is faked here. The
 * transaction fake answers the group lock (`$queryRaw`) and the member lookup
 * the same way Prisma would, which lets each action run its real gate and
 * return path. Expense/settlement actions are deliberately not driven here:
 * they never read `role`, and the settlement ledger needs a full pair harness.
 */
const fake = vi.hoisted(() => {
  const db = {
    $transaction: vi.fn(),
    group: { create: vi.fn(), update: vi.fn(), findFirst: vi.fn() },
    user: { findUnique: vi.fn() },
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
import { rebuildPairAllocations } from '@/lib/settlements';
import {
  archiveGroup,
  cancelInvite,
  createExpense,
  createGroup,
  deleteGroup,
  inviteToGroup,
  renameGroup,
  unarchiveGroup,
} from '@/app/(app)/actions';

const GROUP = 'group-1';
const VIEWER = { id: 'user-1', email: 'owner@example.com', user_metadata: { name: 'Owner' } };

type Tx = {
  $queryRaw: ReturnType<typeof vi.fn>;
  group: { update: ReturnType<typeof vi.fn> };
  groupMember: { findFirst: ReturnType<typeof vi.fn> };
  expense: {
    findMany: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
  };
  groupInvite: {
    findFirst: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    deleteMany: ReturnType<typeof vi.fn>;
  };
};

function makeTx(options: {
  role: string | null;
  archived?: boolean;
  membershipLookups?: ({ id: string; role: string } | null)[];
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
    },
    expense: {
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({ id: 'expense-1', paidById: 'user-1', splits: [] }),
    },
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
});
