/**
 * Give every live group an owner.
 *
 * `GroupMember.role` is the source of truth for group management. Groups
 * created before the owner rule existed have no `owner` row, and the first
 * owner-only write would otherwise leave them unmanageable.
 *
 * The old build can still create ownerless groups until it is replaced, so run
 * this before deployment **and** verify immediately after deployment (or freeze
 * group creation during cutover). Any ownerless group stops the rollout. The
 * script's exit code is that signal.
 *
 * The owner is the earliest-joined member with a real account (`joinedAt`,
 * then `id` for ties): ghost contacts cannot sign in, so they are never
 * promoted. A group with no account-backed member stays ownerless and fails
 * the run.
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
import { runOwnerBackfill } from '../lib/group-owner-backfill';

async function main(): Promise<void> {
  const result = await runOwnerBackfill(
    {
      listGroups: () =>
        db.group.findMany({
          where: { deletedAt: null },
          select: {
            id: true,
            name: true,
            members: {
              select: {
                id: true,
                userId: true,
                joinedAt: true,
                role: true,
                user: { select: { email: true, deletedAt: true } },
              },
            },
          },
          orderBy: { id: 'asc' },
        }),
      promote: async (memberId) => {
        await db.groupMember.update({ where: { id: memberId }, data: { role: 'owner' } });
      },
      countOwnerless: () =>
        db.group.count({
          where: { deletedAt: null, members: { none: { role: 'owner' } } },
        }),
    },
    { dryRun: process.argv.includes('--dry-run') },
  );

  process.exitCode = result.exitCode;
}

main()
  .catch((error) => {
    console.error('Backfill failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.$disconnect();
  });
