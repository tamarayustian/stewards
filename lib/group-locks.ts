import { Prisma } from '@/lib/generated/prisma/client';

export type LockedGroup = {
  id: string;
  archivedAt: Date | null;
  deletedAt: Date | null;
};

export type GroupLockResult =
  | { ok: true; group: LockedGroup }
  | { ok: false; error: 'Group not found.' };

/**
 * Serializes a guarded group write with archive/unarchive. The caller must run
 * this inside its transaction and re-check `archivedAt` on the returned row.
 */
export async function lockGroupForWrite(
  tx: Prisma.TransactionClient,
  groupId: string,
): Promise<GroupLockResult> {
  if (!groupId) return { ok: false, error: 'Group not found.' };

  const groups = await tx.$queryRaw<LockedGroup[]>`
    SELECT id, "archivedAt", "deletedAt"
    FROM "Group"
    WHERE id = ${groupId}
    FOR UPDATE
  `;
  const group = groups[0];

  if (!group || group.deletedAt) return { ok: false, error: 'Group not found.' };
  return { ok: true, group };
}

/** Locks the group before checking membership, so every settings write uses the same gate. */
export async function lockGroupForMemberWrite(
  tx: Prisma.TransactionClient,
  groupId: string,
  userId: string,
): Promise<GroupLockResult> {
  const locked = await lockGroupForWrite(tx, groupId);
  if (!locked.ok) return locked;

  const membership = await tx.groupMember.findFirst({
    where: { groupId, userId },
    select: { id: true },
  });
  if (!membership) return { ok: false, error: 'Group not found.' };

  return locked;
}
