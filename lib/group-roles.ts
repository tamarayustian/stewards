/**
 * Group roles. `GroupMember.role` is a plain string column, so every read
 * normalizes it through `toGroupRole`: anything that is not exactly `owner`
 * is a member and gets no management rights.
 */
export type GroupRole = 'owner' | 'member';

export function toGroupRole(role: string | null | undefined): GroupRole {
  return role === 'owner' ? 'owner' : 'member';
}

/** Rename, archive, unarchive, delete and membership changes: owner only. */
export function canManageGroup(role: string | null | undefined): boolean {
  return toGroupRole(role) === 'owner';
}

/** Invites and invite cancellation: owner only. */
export function canInvite(role: string | null | undefined): boolean {
  return canManageGroup(role);
}

/**
 * Ownership can only move to a real account. A ghost contact has no email and a
 * soft-deleted user cannot sign in, so either would leave the group ownerless.
 */
export function isAccountBackedMember(member: {
  email: string | null;
  deletedAt: Date | null;
}): boolean {
  return member.email !== null && member.email !== '' && member.deletedAt === null;
}

/**
 * The role a merged membership keeps. Claiming a ghost collapses two
 * memberships of one group into one, and dropping the ghost's row must never
 * demote the group: owner wins whichever side held it.
 */
export function mergeGroupRoles(
  a: string | null | undefined,
  b: string | null | undefined,
): GroupRole {
  return canManageGroup(a) || canManageGroup(b) ? 'owner' : 'member';
}
