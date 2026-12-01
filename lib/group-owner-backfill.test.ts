import { describe, expect, it, vi } from 'vitest';

import {
  ownerBackfillExitCode,
  planOwnerBackfill,
  runOwnerBackfill,
  type OwnerBackfillGroup,
  type OwnerBackfillMember,
} from './group-owner-backfill';

const at = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

const member = (
  id: string,
  joinedAt: string,
  role = 'member',
  userId = `user-${id}`,
): OwnerBackfillMember => ({
  id,
  userId,
  joinedAt: at(joinedAt),
  role,
  user: { email: `${userId}@example.com`, deletedAt: null },
});

const ghost = (id: string, joinedAt: string, role = 'member'): OwnerBackfillMember => ({
  id,
  userId: `ghost-${id}`,
  joinedAt: at(joinedAt),
  role,
  user: { email: null, deletedAt: null },
});

const deletedAccount = (id: string, joinedAt: string): OwnerBackfillMember => ({
  ...member(id, joinedAt),
  user: { email: `deleted-${id}@example.com`, deletedAt: at('2026-02-01') },
});

const group = (id: string, members: OwnerBackfillMember[]): OwnerBackfillGroup => ({
  id,
  name: `Group ${id}`,
  members,
});

function memoryStore(groups: OwnerBackfillGroup[]) {
  const promote = vi.fn(async (memberId: string) => {
    for (const g of groups) {
      const target = g.members.find((m) => m.id === memberId);
      if (target) target.role = 'owner';
    }
  });
  const countOwnerless = vi.fn(
    async () => groups.filter((g) => !g.members.some((m) => m.role === 'owner')).length,
  );

  return {
    groups,
    promote,
    countOwnerless,
    store: {
      listGroups: async () => groups,
      promote,
      countOwnerless,
    },
  };
}

describe('planOwnerBackfill', () => {
  it('chooses the earliest joined member regardless of input order', () => {
    const plan = planOwnerBackfill([
      group('g1', [member('late', '2026-03-01'), member('early', '2026-01-01')]),
    ]);

    expect(plan).toEqual([
      {
        kind: 'promote',
        groupId: 'g1',
        name: 'Group g1',
        memberId: 'early',
        userId: 'user-early',
      },
    ]);
  });

  it('breaks a joinedAt tie by membership id', () => {
    const plan = planOwnerBackfill([
      group('g1', [member('b', '2026-01-01'), member('a', '2026-01-01')]),
    ]);

    expect(plan[0]).toMatchObject({ kind: 'promote', memberId: 'a' });
  });

  it('skips a ghost that joined before the account, even with a lower id', () => {
    const plan = planOwnerBackfill([
      group('g1', [ghost('a', '2026-01-01'), member('z', '2026-06-01')]),
    ]);

    expect(plan[0]).toMatchObject({ kind: 'promote', memberId: 'z' });
  });

  it('picks the account when a ghost joined at the same time', () => {
    const plan = planOwnerBackfill([
      group('g1', [ghost('a', '2026-01-01'), member('z', '2026-01-01')]),
    ]);

    expect(plan[0]).toMatchObject({ kind: 'promote', memberId: 'z' });
  });

  it('skips a soft-deleted account', () => {
    const plan = planOwnerBackfill([
      group('g1', [deletedAccount('a', '2026-01-01'), member('z', '2026-06-01')]),
    ]);

    expect(plan[0]).toMatchObject({ kind: 'promote', memberId: 'z' });
  });

  it('leaves a group that already has an owner alone', () => {
    const plan = planOwnerBackfill([
      group('g1', [member('m1', '2026-01-01'), member('o1', '2026-06-01', 'owner')]),
    ]);

    expect(plan).toEqual([{ kind: 'owned', groupId: 'g1' }]);
  });

  it('keeps an existing ghost owner untouched', () => {
    const plan = planOwnerBackfill([
      group('g1', [member('m1', '2026-01-01'), ghost('o1', '2026-06-01', 'owner')]),
    ]);

    expect(plan).toEqual([{ kind: 'owned', groupId: 'g1' }]);
  });

  it('reports a group with no members instead of inventing one', () => {
    expect(planOwnerBackfill([group('g1', [])])).toEqual([
      { kind: 'ownerless', groupId: 'g1', name: 'Group g1', reason: 'no-members' },
    ]);
  });

  it('reports an all-ghost group as ownerless instead of promoting a ghost', () => {
    expect(planOwnerBackfill([group('g1', [ghost('a', '2026-01-01')])])).toEqual([
      { kind: 'ownerless', groupId: 'g1', name: 'Group g1', reason: 'no-account' },
    ]);
  });
});

describe('runOwnerBackfill', () => {
  it('promotes the planned member and converges', async () => {
    const { store, promote } = memoryStore([
      group('g1', [member('late', '2026-03-01'), member('early', '2026-01-01')]),
    ]);

    const result = await runOwnerBackfill(store, { dryRun: false, log: () => {} });

    expect(promote).toHaveBeenCalledWith('early');
    expect(result).toMatchObject({ found: 1, promoted: 1, skipped: 0, remaining: 0, exitCode: 0 });
  });

  it('is idempotent: a second run finds nothing to promote', async () => {
    const { store, promote } = memoryStore([group('g1', [member('m1', '2026-01-01')])]);

    await runOwnerBackfill(store, { dryRun: false, log: () => {} });
    const second = await runOwnerBackfill(store, { dryRun: false, log: () => {} });

    expect(promote).toHaveBeenCalledTimes(1);
    expect(second).toMatchObject({ found: 0, promoted: 0, exitCode: 0 });
  });

  it('preserves an existing owner', async () => {
    const { store, promote } = memoryStore([
      group('g1', [member('o1', '2026-06-01', 'owner'), member('m1', '2026-01-01')]),
    ]);

    const result = await runOwnerBackfill(store, { dryRun: false, log: () => {} });

    expect(promote).not.toHaveBeenCalled();
    expect(result).toMatchObject({ found: 0, promoted: 0, exitCode: 0 });
  });

  it('a dry run writes nothing and succeeds when every group can be owned', async () => {
    const { store, promote, countOwnerless } = memoryStore([
      group('g1', [member('m1', '2026-01-01')]),
    ]);

    const result = await runOwnerBackfill(store, { dryRun: true, log: () => {} });

    expect(promote).not.toHaveBeenCalled();
    expect(countOwnerless).not.toHaveBeenCalled();
    expect(result).toMatchObject({ promoted: 1, skipped: 0, remaining: 1, exitCode: 0 });
  });

  it('fails a real run when a group has no members', async () => {
    const { store } = memoryStore([group('g1', [])]);

    const result = await runOwnerBackfill(store, { dryRun: false, log: () => {} });

    expect(result).toMatchObject({ skipped: 1, remaining: 1, exitCode: 1 });
  });

  it('fails a dry run when a group has no members', async () => {
    const { store, promote } = memoryStore([group('g1', [])]);

    const result = await runOwnerBackfill(store, { dryRun: true, log: () => {} });

    expect(promote).not.toHaveBeenCalled();
    expect(result).toMatchObject({ skipped: 1, remaining: 1, exitCode: 1 });
  });

  it.each([false, true])(
    'fails (dryRun=%j) when the only members are ghosts and promotes nobody',
    async (dryRun) => {
      const { store, promote } = memoryStore([group('g1', [ghost('g1', '2026-01-01')])]);

      const result = await runOwnerBackfill(store, { dryRun, log: () => {} });

      expect(promote).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        found: 1,
        promoted: 0,
        skipped: 1,
        remaining: 1,
        exitCode: 1,
      });
    },
  );

  it('fails a real run when anything remains ownerless', async () => {
    const { store } = memoryStore([group('g1', [member('m1', '2026-01-01')])]);
    // Simulate a write that did not stick: the count still finds the group.
    store.countOwnerless.mockImplementation(async () => 1);

    const result = await runOwnerBackfill(store, { dryRun: false, log: () => {} });

    expect(result).toMatchObject({ promoted: 1, remaining: 1, exitCode: 1 });
  });
});

describe('ownerBackfillExitCode', () => {
  it('passes only a dry run that leaves no skipped group', () => {
    expect(ownerBackfillExitCode({ dryRun: true, skipped: 0, remaining: 3 })).toBe(0);
    expect(ownerBackfillExitCode({ dryRun: true, skipped: 1, remaining: 3 })).toBe(1);
  });

  it('requires a real run to leave zero ownerless groups', () => {
    expect(ownerBackfillExitCode({ dryRun: false, skipped: 0, remaining: 0 })).toBe(0);
    expect(ownerBackfillExitCode({ dryRun: false, skipped: 0, remaining: 1 })).toBe(1);
    expect(ownerBackfillExitCode({ dryRun: false, skipped: 1, remaining: 0 })).toBe(1);
  });
});
