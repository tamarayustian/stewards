/**
 * Give every live group an owner.
 *
 * `GroupMember.role` is the source of truth for group management. Groups
 * created before the owner rule existed have no `owner` row, and the first
 * owner-only write would otherwise leave them unmanageable. Enforcement must
 * ship only after this script has run: deploy order is
 * `pnpm db:backfill-group-owners` before the owner-only actions, and the
 * script's exit code is the signal that any group is still ownerless.
 *
 * The owner is the earliest-joined member (`joinedAt`, then `id` for ties),
 * which matches who created the group in practice.
 *
 * Idempotent: it selects only groups with no owner, so a second run finds
 * nothing.
 *
 * Usage:
 *   pnpm db:backfill-group-owners --dry-run   print the plan, write nothing
 *   pnpm db:backfill-group-owners             assign owners
 */

import 'dotenv/config';

import db from '../lib/db';

const OWNER = 'owner';

async function main(): Promise<void> {
  const dryRun = process.argv.includes('--dry-run');

  const groups = await db.group.findMany({
    where: { deletedAt: null, members: { none: { role: OWNER } } },
    select: {
      id: true,
      name: true,
      members: {
        select: { id: true, userId: true, joinedAt: true },
        orderBy: [{ joinedAt: 'asc' }, { id: 'asc' }],
      },
    },
    orderBy: { id: 'asc' },
  });

  if (dryRun) {
    console.log('Dry run — no rows will be written.');
  }
  console.log(`Found ${groups.length} group(s) without an owner.`);

  let assigned = 0;
  let skipped = 0;

  for (const group of groups) {
    const candidate = group.members[0];
    if (!candidate) {
      // A live group with no members cannot be owned; report it rather than
      // inventing a membership.
      console.log(`No members to promote in group ${group.id} (${group.name}).`);
      skipped += 1;
      continue;
    }

    if (!dryRun) {
      await db.groupMember.update({
        where: { id: candidate.id },
        data: { role: OWNER },
      });
    }

    assigned += 1;
    console.log(
      `${dryRun ? 'Would make' : 'Made'} user ${candidate.userId} owner of group ${group.id} (${group.name}).`,
    );
  }

  console.log(
    `${dryRun ? 'Would assign' : 'Assigned'} ${assigned} owner(s); ${skipped} group(s) had no members to promote.`,
  );

  if (dryRun) {
    console.log(`${groups.length} ownerless group(s) remain (dry run — nothing written)`);
    return;
  }

  const remaining = await db.group.count({
    where: { deletedAt: null, members: { none: { role: OWNER } } },
  });
  console.log(`${remaining} ownerless group(s) remain`);
  if (remaining > 0) {
    process.exitCode = 1;
  }
}

main()
  .catch((error) => {
    console.error('Backfill failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.$disconnect();
  });
