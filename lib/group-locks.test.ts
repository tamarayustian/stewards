import { describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@/lib/generated/prisma/client';
import { lockGroupForMemberWrite, lockGroupForWrite } from './group-locks';

type Row = { id: string; archivedAt: Date | null; deletedAt: Date | null };

const live: Row = { id: 'group-1', archivedAt: null, deletedAt: null };
const archived: Row = { ...live, archivedAt: new Date('2026-11-01T00:00:00.000Z') };

function transaction(rows: Row[], member: { role: string } | null = { role: 'member' }) {
  const queryRaw = vi.fn().mockResolvedValue(rows);
  const findFirst = vi.fn().mockResolvedValue(member);
  const client = {
    $queryRaw: queryRaw,
    groupMember: { findFirst },
  } as unknown as Prisma.TransactionClient;

  return { client, queryRaw, findFirst };
}

describe('lockGroupForWrite', () => {
  it('locks and returns a live group row', async () => {
    const { client, queryRaw } = transaction([live]);

    await expect(lockGroupForWrite(client, 'group-1')).resolves.toEqual({
      ok: true,
      group: live,
    });
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it('rejects a missing group', async () => {
    const { client } = transaction([]);

    await expect(lockGroupForWrite(client, 'group-1')).resolves.toEqual({
      ok: false,
      error: 'Group not found.',
    });
  });

  it('rejects a deleted group', async () => {
    const { client } = transaction([{ ...live, deletedAt: new Date('2026-11-01T00:00:00.000Z') }]);

    await expect(lockGroupForWrite(client, 'group-1')).resolves.toEqual({
      ok: false,
      error: 'Group not found.',
    });
  });

  it('returns an archived row so the caller can reject the write', async () => {
    const { client } = transaction([archived]);

    await expect(lockGroupForWrite(client, 'group-1')).resolves.toEqual({
      ok: true,
      group: archived,
    });
  });

  it('rejects a blank group id without querying', async () => {
    const { client, queryRaw } = transaction([live]);

    await expect(lockGroupForWrite(client, '')).resolves.toEqual({
      ok: false,
      error: 'Group not found.',
    });
    expect(queryRaw).not.toHaveBeenCalled();
  });
});

describe('lockGroupForMemberWrite', () => {
  it('rejects a non-member after locking', async () => {
    const { client, queryRaw, findFirst } = transaction([live], null);

    await expect(lockGroupForMemberWrite(client, 'group-1', 'user-1')).resolves.toEqual({
      ok: false,
      error: 'Group not found.',
    });
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(findFirst).toHaveBeenCalledTimes(1);
  });

  it('returns the locked group and member role', async () => {
    const { client } = transaction([live], { role: 'member' });

    await expect(lockGroupForMemberWrite(client, 'group-1', 'user-1')).resolves.toEqual({
      ok: true,
      group: live,
      role: 'member',
    });
  });

  it('returns the owner role so callers can allow management', async () => {
    const { client } = transaction([live], { role: 'owner' });

    await expect(lockGroupForMemberWrite(client, 'group-1', 'user-1')).resolves.toEqual({
      ok: true,
      group: live,
      role: 'owner',
    });
  });
});
