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
