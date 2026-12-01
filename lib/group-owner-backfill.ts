import { toGroupRole } from '@/lib/group-roles';

/**
 * Owner backfill decisions, kept pure so the script's ordering, tie-break and
 * idempotency are testable without a database.
 */
export type OwnerBackfillMember = {
  id: string;
  userId: string;
  joinedAt: Date;
  role: string;
  user: {
    email: string | null;
    deletedAt: Date | null;
  };
};

export type OwnerBackfillGroup = {
  id: string;
  name: string;
  members: OwnerBackfillMember[];
};

export type OwnerBackfillAction =
  | { kind: 'promote'; groupId: string; name: string; memberId: string; userId: string }
  | { kind: 'owned'; groupId: string }
  | {
      kind: 'ownerless';
      groupId: string;
      name: string;
      reason: 'no-members' | 'no-account';
    };

/**
 * Only a member with a real account can own a group: a ghost contact cannot
 * sign in, so promoting one would make the group unmanageable by anyone.
 */
export function isAccountBacked(member: OwnerBackfillMember): boolean {
  return member.user.email !== null && member.user.deletedAt === null;
}

/**
 * The member who becomes owner: among account-backed members, earliest
 * `joinedAt`, ties broken by membership `id`. Sorting here (not in SQL) makes
 * the rule single-sourced, and groups that already have an owner are left alone
 * even if a caller passes them in.
 */
function nextOwner(members: OwnerBackfillMember[]): OwnerBackfillMember | undefined {
  return members.filter(isAccountBacked).sort((a, b) => {
    const joined = a.joinedAt.getTime() - b.joinedAt.getTime();
    if (joined !== 0) return joined;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  })[0];
}

export function planOwnerBackfill(groups: OwnerBackfillGroup[]): OwnerBackfillAction[] {
  return groups.map((group) => {
    if (group.members.some((member) => toGroupRole(member.role) === 'owner')) {
      return { kind: 'owned' as const, groupId: group.id };
    }

    const owner = nextOwner(group.members);
    if (!owner) {
      return {
        kind: 'ownerless' as const,
        groupId: group.id,
        name: group.name,
        reason: group.members.length === 0 ? ('no-members' as const) : ('no-account' as const),
      };
    }

    return {
      kind: 'promote' as const,
      groupId: group.id,
      name: group.name,
      memberId: owner.id,
      userId: owner.userId,
    };
  });
}

export interface OwnerBackfillStore {
  listGroups(): Promise<OwnerBackfillGroup[]>;
  promote(memberId: string): Promise<void>;
  countOwnerless(): Promise<number>;
}

export type OwnerBackfillResult = {
  found: number;
  promoted: number;
  skipped: number;
  remaining: number;
  exitCode: number;
};

/**
 * A group with no owner candidate can never be owned, and after a real run any
 * group still ownerless means the backfill did not converge. Both stop a
 * rollout; a dry run only reports the unassignable case because nothing was
 * written.
 */
export function ownerBackfillExitCode(input: {
  dryRun: boolean;
  skipped: number;
  remaining: number;
}): number {
  return input.skipped > 0 || (!input.dryRun && input.remaining > 0) ? 1 : 0;
}

export async function runOwnerBackfill(
  store: OwnerBackfillStore,
  options: { dryRun: boolean; log?: (line: string) => void },
): Promise<OwnerBackfillResult> {
  const { dryRun } = options;
  const log = options.log ?? console.log;

  const actions = planOwnerBackfill(await store.listGroups());
  const candidates = actions.filter((action) => action.kind !== 'owned');

  if (dryRun) log('Dry run — no rows will be written.');
  log(`Found ${candidates.length} group(s) without an owner.`);

  let promoted = 0;
  let skipped = 0;

  for (const action of candidates) {
    if (action.kind === 'ownerless') {
      log(
        action.reason === 'no-members'
          ? `No members to promote in group ${action.groupId} (${action.name}).`
          : `No account-backed member to promote in group ${action.groupId} (${action.name}); it stays ownerless.`,
      );
      skipped += 1;
      continue;
    }

    if (!dryRun) await store.promote(action.memberId);

    promoted += 1;
    log(
      `${dryRun ? 'Would make' : 'Made'} user ${action.userId} owner of group ${action.groupId} (${action.name}).`,
    );
  }

  log(
    `${dryRun ? 'Would assign' : 'Assigned'} ${promoted} owner(s); ${skipped} group(s) had no eligible owner.`,
  );

  const remaining = dryRun ? candidates.length : await store.countOwnerless();
  log(
    dryRun
      ? `${remaining} ownerless group(s) remain (dry run — nothing written)`
      : `${remaining} ownerless group(s) remain`,
  );

  return {
    found: candidates.length,
    promoted,
    skipped,
    remaining,
    exitCode: ownerBackfillExitCode({ dryRun, skipped, remaining }),
  };
}
