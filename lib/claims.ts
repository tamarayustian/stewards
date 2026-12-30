import db from '@/lib/db';
import {
  findClaimSelfShareNormalizations,
  type ClaimSelfShareNormalization,
} from '@/lib/claim-merge';
import { lockExpenseForWrite } from '@/lib/expense-locks';
import { Prisma } from '@/lib/generated/prisma/client';
import { mergeGroupRoles, toGroupRole } from '@/lib/group-roles';
import { affectedPairsForExpenses, mergeAffectedPairs } from '@/lib/settlement-pairs';
import { rebuildPairAllocations, resetPayerSelfSplit, toCents } from '@/lib/settlements';

export interface GhostIdentity {
  id: string;
  email: string | null;
  name: string;
  phone: string | null;
}

export function normalizeName(name: string): string {
  return name.trim().toLowerCase();
}

export function matchesIdentity(
  identity: { email?: string | null; name: string; phone?: string | null },
  ghost: GhostIdentity,
): boolean {
  if (identity.email && ghost.email && ghost.email === identity.email) return true;
  if (normalizeName(ghost.name) === normalizeName(identity.name)) return true;
  if (identity.phone && ghost.phone && ghost.phone === identity.phone) return true;
  return false;
}

export function filterUnclaimed(
  ghosts: GhostIdentity[],
  existingPairs: Set<string>,
): GhostIdentity[] {
  return ghosts.filter((g) => !existingPairs.has(g.id));
}

export interface GhostSplitLike {
  id: string;
  expenseId: string;
  amount: string | number;
}

export interface OccupiedSplitLike {
  expenseId: string;
  id: string;
}

export type SplitDecision =
  | { kind: 'repoint'; splitId: string }
  | { kind: 'sum'; splitId: string; expenseId: string; amount: string | number };

export function decideSplitTransfers(
  ghostSplits: GhostSplitLike[],
  occupied: OccupiedSplitLike[],
): SplitDecision[] {
  const byExpense = new Map(occupied.map((o) => [o.expenseId, o]));
  return ghostSplits.map((split) => {
    if (byExpense.has(split.expenseId)) {
      return { kind: 'sum', splitId: split.id, expenseId: split.expenseId, amount: split.amount };
    }
    return { kind: 'repoint', splitId: split.id };
  });
}

export type RepointDecision = { kind: 'repoint'; id: string } | { kind: 'drop'; id: string };

export function decideRepoints(
  items: { id: string; key: string }[],
  occupiedKeys: Set<string>,
): RepointDecision[] {
  return items.map((item) =>
    occupiedKeys.has(item.key) ? { kind: 'drop', id: item.id } : { kind: 'repoint', id: item.id },
  );
}

/** Money as integer minor units, matching the ledger's internal representation. */
export type SplitTotals = {
  amountCents: number;
  settledCents: number;
  settledAt: Date | null;
};

/**
 * Totals for a split that absorbs another split of the same expense.
 *
 * The settled projection is summed rather than dropped: the absorbed share was
 * paid too, and the rebuild that follows re-derives the real allocation from the
 * surviving payments. `settledAt` survives only when the merged share ends fully
 * settled, so a part-paid merge never claims to be closed.
 */
export function mergeSplitTotals(target: SplitTotals, absorbed: SplitTotals): SplitTotals {
  const amountCents = target.amountCents + absorbed.amountCents;
  const settledCents = target.settledCents + absorbed.settledCents;
  return {
    amountCents,
    settledCents,
    settledAt: settledCents >= amountCents ? (target.settledAt ?? absorbed.settledAt) : null,
  };
}

export type GhostSettlementLike = {
  id: string;
  fromUserId: string;
  toUserId: string;
  groupId?: string | null;
};

export type SettlementMergeDecision =
  | { kind: 'keep'; id: string; groupId?: string | null }
  | {
      kind: 'repoint';
      id: string;
      fromUserId: string;
      toUserId: string;
      groupId?: string | null;
    }
  | { kind: 'drop'; id: string; groupId?: string | null };

/**
 * Payments that named the ghost now belong to the person claiming it, because
 * they are the same human. A payment that ends up between one user and themself
 * is not a transfer (no self-payment invariant) and is dropped.
 */
export function decideSettlementRepoints(
  settlements: GhostSettlementLike[],
  ghostId: string,
  targetUserId: string,
): SettlementMergeDecision[] {
  return settlements.map((settlement) => {
    const fromUserId = settlement.fromUserId === ghostId ? targetUserId : settlement.fromUserId;
    const toUserId = settlement.toUserId === ghostId ? targetUserId : settlement.toUserId;
    const groupId = settlement.groupId === undefined ? {} : { groupId: settlement.groupId };
    if (fromUserId === toUserId) return { kind: 'drop', id: settlement.id, ...groupId };
    if (fromUserId === settlement.fromUserId && toUserId === settlement.toUserId) {
      return { kind: 'keep', id: settlement.id, ...groupId };
    }
    return { kind: 'repoint', id: settlement.id, fromUserId, toUserId, ...groupId };
  });
}

/**
 * The pair each repointed payment now belongs to. A repointed payment can end up
 * holding nothing but unapplied credit (its old allocations were released with
 * the ghost's rows); the pair still has to be rebuilt so that credit can clear
 * the claimant's surviving splits instead of sitting unused. Kept payments
 * change no pair, and a dropped one has no counterparty by construction.
 */
export function settlementRepointPairs(decisions: SettlementMergeDecision[]): string[][] {
  return decisions.flatMap((decision) =>
    decision.kind === 'repoint' && !decision.groupId
      ? [[decision.fromUserId, decision.toUserId]]
      : [],
  );
}

function fromCents(cents: number): Prisma.Decimal {
  return new Prisma.Decimal(cents).div(100);
}

/**
 * The active expenses a merge can turn into, or merge into, a target self-share.
 *
 * Ghost-paid expenses qualify without a target split: the ghost's own row is
 * repointed to the target, so it becomes the payer's self-share on its own.
 * Target-paid expenses only qualify through a ghost split, which merges into the
 * target's existing own row. The group/soft-delete guard matches the merge's
 * affected-expense discovery because rows outside the active ledger are never
 * rebuilt.
 */
function claimNormalizationWhere(ghostId: string, targetUserId: string): Prisma.ExpenseWhereInput {
  return {
    deletedAt: null,
    OR: [{ paidById: ghostId }, { paidById: targetUserId, splits: { some: { userId: ghostId } } }],
    AND: [{ OR: [{ groupId: null }, { group: { deletedAt: null } }] }],
  };
}

/**
 * Lock the candidate expenses in id order, then re-read their authoritative shape.
 *
 * Sorting before `FOR UPDATE` keeps two overlapping claims/merges from
 * interleaving lock order. A new expense that matches `where` and arrives
 * between the candidate read and the locked re-read is picked up by that
 * re-read, but it was never locked, so this is not full serialization — see the
 * residual documented in AGENTS.md. The planner classifies any late row without
 * a lock.
 */
async function lockClaimExpenses(
  tx: Prisma.TransactionClient,
  where: Prisma.ExpenseWhereInput,
  ghostId: string,
  targetUserId: string,
) {
  const candidates = await tx.expense.findMany({
    where,
    select: { id: true },
  });
  const ids = [...new Set(candidates.map((expense) => expense.id))].sort();
  for (const id of ids) {
    await lockExpenseForWrite(tx, id);
  }

  return tx.expense.findMany({
    where,
    select: {
      id: true,
      note: true,
      amount: true,
      currency: true,
      paidById: true,
      splits: {
        where: { userId: { in: [ghostId, targetUserId] } },
        select: {
          id: true,
          userId: true,
          amount: true,
          settledAmount: true,
          settledAt: true,
          allocations: { select: { amount: true } },
        },
      },
    },
  });
}

/**
 * Plan the projection resets a merge needs, against the locked expense rows.
 *
 * The plan names only expenses whose merged self-share carries settled money;
 * a clean non-zero self-share produces no entry and keeps its amount.
 */
export async function lockAndPlanClaimSelfShareNormalizations(
  tx: Prisma.TransactionClient,
  ghostId: string,
  targetUserId: string,
): Promise<ClaimSelfShareNormalization[]> {
  const expenses = await lockClaimExpenses(
    tx,
    claimNormalizationWhere(ghostId, targetUserId),
    ghostId,
    targetUserId,
  );
  return findClaimSelfShareNormalizations({ ghostId, targetUserId, expenses });
}

export async function mergeGhostIntoUser(
  tx: Prisma.TransactionClient,
  ghostId: string,
  targetUserId: string,
  normalizations: readonly ClaimSelfShareNormalization[],
): Promise<void> {
  // Every expense the ghost touches can change a pair's ledger position: its
  // payer becomes the target, or its split moves to the target. Capture the
  // pre-merge shapes before any mutation: some pairs disappear entirely (a
  // ghost-paid expense where the target holds the only remaining share) and must
  // still be rebuilt or they keep a phantom debt.
  const preMergeExpenses = await tx.expense.findMany({
    where: {
      OR: [{ paidById: ghostId }, { splits: { some: { userId: ghostId } } }],
    },
    select: {
      id: true,
      paidById: true,
      groupId: true,
      splits: { select: { userId: true } },
    },
  });
  const affectedExpenseIds = new Set(preMergeExpenses.map((expense) => expense.id));

  await tx.expense.updateMany({
    where: { paidById: ghostId },
    data: { paidById: targetUserId },
  });

  const ghostSplits = await tx.expenseSplit.findMany({
    where: { userId: ghostId },
    select: {
      id: true,
      expenseId: true,
      amount: true,
      settledAmount: true,
      settledAt: true,
    },
  });
  if (ghostSplits.length > 0) {
    for (const split of ghostSplits) affectedExpenseIds.add(split.expenseId);

    const targetSplits = await tx.expenseSplit.findMany({
      where: { userId: targetUserId, expenseId: { in: ghostSplits.map((s) => s.expenseId) } },
      select: {
        id: true,
        expenseId: true,
        amount: true,
        settledAmount: true,
        settledAt: true,
      },
    });
    const decisions = decideSplitTransfers(
      ghostSplits.map((s) => ({ id: s.id, expenseId: s.expenseId, amount: s.amount.toString() })),
      targetSplits,
    );
    // Allocations restrict-delete their split, so the doomed splits' allocations
    // are released before the rows go; the rebuild re-creates what survives.
    const doomedSplitIds: string[] = [];
    for (let i = 0; i < ghostSplits.length; i++) {
      const decision = decisions[i];
      if (decision.kind === 'sum') {
        const target = targetSplits.find((t) => t.expenseId === ghostSplits[i].expenseId)!;
        const merged = mergeSplitTotals(
          {
            amountCents: toCents(target.amount),
            settledCents: toCents(target.settledAmount),
            settledAt: target.settledAt,
          },
          {
            amountCents: toCents(ghostSplits[i].amount),
            settledCents: toCents(ghostSplits[i].settledAmount),
            settledAt: ghostSplits[i].settledAt,
          },
        );
        await tx.expenseSplit.update({
          where: { id: target.id },
          data: {
            amount: fromCents(merged.amountCents),
            settledAmount: fromCents(merged.settledCents),
            settledAt: merged.settledAt,
          },
        });
        doomedSplitIds.push(ghostSplits[i].id);
      } else {
        await tx.expenseSplit.update({
          where: { id: ghostSplits[i].id },
          data: { userId: targetUserId },
        });
      }
    }
    if (doomedSplitIds.length > 0) {
      await tx.settlementAllocation.deleteMany({
        where: { splitId: { in: doomedSplitIds } },
      });
      await tx.expenseSplit.deleteMany({ where: { id: { in: doomedSplitIds } } });
    }
  }

  // A merge can leave the target holding a payer self-share. Only its settled
  // projection and allocations are invalid — the natural amount stays. Reset
  // after the split collision/repoint (so the surviving row is the one cleared)
  // and before the pair rebuilds, which never match a payer self-share.
  const normalizationExpenseIds = [
    ...new Set(normalizations.map((normalization) => normalization.expenseId)),
  ];
  for (const expenseId of normalizationExpenseIds) {
    await resetPayerSelfSplit(tx, expenseId, targetUserId);
  }

  const ghostMemberships = await tx.groupMember.findMany({
    where: { userId: ghostId },
    select: { id: true, groupId: true, role: true },
  });
  if (ghostMemberships.length > 0) {
    const targetMemberships = await tx.groupMember.findMany({
      where: { userId: targetUserId, groupId: { in: ghostMemberships.map((m) => m.groupId) } },
      select: { id: true, groupId: true, role: true },
    });
    const targetsByGroup = new Map(targetMemberships.map((m) => [m.groupId, m]));
    const decisions = decideRepoints(
      ghostMemberships.map((m) => ({ id: m.id, key: m.groupId })),
      new Set(targetMemberships.map((m) => m.groupId)),
    );
    for (let i = 0; i < decisions.length; i++) {
      const decision = decisions[i];
      if (decision.kind === 'drop') {
        // The survivor keeps the strongest role: dropping the ghost's owner row
        // must never leave the group ownerless.
        const target = targetsByGroup.get(ghostMemberships[i].groupId);
        if (target) {
          const merged = mergeGroupRoles(target.role, ghostMemberships[i].role);
          if (merged !== toGroupRole(target.role)) {
            await tx.groupMember.update({
              where: { id: target.id },
              data: { role: merged },
            });
          }
        }
        await tx.groupMember.delete({ where: { id: decision.id } });
      } else {
        await tx.groupMember.update({ where: { id: decision.id }, data: { userId: targetUserId } });
      }
    }
  }

  const ownerContacts = await tx.contact.findMany({
    where: { ownerId: ghostId },
    select: { id: true, contactId: true },
  });
  if (ownerContacts.length > 0) {
    const targetHas = await tx.contact.findMany({
      where: { ownerId: targetUserId, contactId: { in: ownerContacts.map((c) => c.contactId) } },
      select: { contactId: true },
    });
    const decisions = decideRepoints(
      ownerContacts.map((c) => ({ id: c.id, key: c.contactId })),
      new Set(targetHas.map((c) => c.contactId)),
    );
    for (const decision of decisions) {
      if (decision.kind === 'drop') {
        await tx.contact.delete({ where: { id: decision.id } });
      } else {
        await tx.contact.update({ where: { id: decision.id }, data: { ownerId: targetUserId } });
      }
    }
  }

  const contactLinks = await tx.contact.findMany({
    where: { contactId: ghostId },
    select: { id: true, ownerId: true },
  });
  if (contactLinks.length > 0) {
    const targetLinked = await tx.contact.findMany({
      where: { contactId: targetUserId, ownerId: { in: contactLinks.map((c) => c.ownerId) } },
      select: { ownerId: true },
    });
    const decisions = decideRepoints(
      contactLinks.map((c) => ({ id: c.id, key: c.ownerId })),
      new Set(targetLinked.map((c) => c.ownerId)),
    );
    for (const decision of decisions) {
      if (decision.kind === 'drop') {
        await tx.contact.delete({ where: { id: decision.id } });
      } else {
        await tx.contact.update({ where: { id: decision.id }, data: { contactId: targetUserId } });
      }
    }
  }

  // Payments naming the ghost belong to the same human, so they move to the
  // target. Both sides landing on the target would be a self-payment, which the
  // ledger does not allow; those are soft-deleted with their allocations.
  const ghostSettlements = await tx.settlement.findMany({
    where: { OR: [{ fromUserId: ghostId }, { toUserId: ghostId }] },
    select: { id: true, fromUserId: true, toUserId: true, groupId: true },
  });
  const settlementDecisions = decideSettlementRepoints(ghostSettlements, ghostId, targetUserId);
  for (const decision of settlementDecisions) {
    if (decision.kind === 'drop') {
      await tx.settlementAllocation.deleteMany({ where: { settlementId: decision.id } });
      await tx.settlement.update({
        where: { id: decision.id },
        data: { deletedAt: new Date() },
      });
    } else if (decision.kind === 'repoint') {
      await tx.settlement.update({
        where: { id: decision.id },
        data: { fromUserId: decision.fromUserId, toUserId: decision.toUserId },
      });
    }
  }

  // The ghost's identity is the same human's identity. Read it before the row
  // goes, then fill only the target fields that are still empty; a profile the
  // target already completed wins.
  const ghostIdentity = await tx.user.findUnique({
    where: { id: ghostId },
    select: { email: true, phone: true },
  });

  await tx.user.delete({ where: { id: ghostId } });

  const targetIdentity = await tx.user.findUnique({
    where: { id: targetUserId },
    select: { email: true, phone: true },
  });
  const identityUpdate: { email?: string; phone?: string } = {};
  if (targetIdentity?.email === null && ghostIdentity?.email) {
    identityUpdate.email = ghostIdentity.email;
  }
  if (targetIdentity?.phone === null && ghostIdentity?.phone) {
    identityUpdate.phone = ghostIdentity.phone;
  }
  if (identityUpdate.email !== undefined || identityUpdate.phone !== undefined) {
    await tx.user.update({ where: { id: targetUserId }, data: identityUpdate });
  }

  // Rebuild every pair whose shape this merge changed, in the same transaction:
  // the settled-amount projection and its allocations must never lag the merge.
  // The union covers the pre-merge pairs (including ones the merge removed), the
  // post-merge pairs, and the new counterparties repointed payments landed on —
  // otherwise pure credit never gets applied.
  const postMergeExpenses = await tx.expense.findMany({
    where: { id: { in: [...affectedExpenseIds] } },
    select: { paidById: true, groupId: true, splits: { select: { userId: true } } },
  });
  const pairs = mergeAffectedPairs(
    affectedPairsForExpenses(preMergeExpenses),
    affectedPairsForExpenses(postMergeExpenses),
    settlementRepointPairs(settlementDecisions),
  );
  for (const [userAId, userBId] of pairs) {
    await rebuildPairAllocations(tx, userAId, userBId);
  }
}

export async function syncPendingClaims(userId: string): Promise<void> {
  // All three reads are independent; batching them keeps login to one round trip.
  const [user, ghosts, existing] = await Promise.all([
    db.user.findUnique({
      where: { id: userId },
      select: { email: true, name: true, phone: true },
    }),
    db.user.findMany({
      where: { id: { not: userId }, isRegistered: false, deletedAt: null },
      select: { id: true, email: true, name: true, phone: true },
    }),
    db.userClaim.findMany({
      where: { userId },
      select: { ghostId: true },
    }),
  ]);
  if (!user || ghosts.length === 0) return;

  const ghostRows: GhostIdentity[] = ghosts;
  const existingPairs = new Set(existing.map((e) => e.ghostId));

  const matches = filterUnclaimed(
    ghostRows.filter((g) =>
      matchesIdentity({ email: user.email, name: user.name, phone: user.phone }, g),
    ),
    existingPairs,
  );

  if (matches.length > 0) {
    await db.userClaim.createMany({
      data: matches.map((g) => ({ userId, ghostId: g.id })),
    });
  }
}

export async function countPendingClaims(userId: string): Promise<number> {
  return db.userClaim.count({ where: { userId, status: 'pending' } });
}

export type PendingClaimRow = {
  claimId: string;
  ghostName: string;
  adderName: string | null;
  sharedExpenseCount: number;
};

export async function listPendingClaims(userId: string): Promise<PendingClaimRow[]> {
  const claims = await db.userClaim.findMany({
    where: { userId, status: 'pending' },
    include: { ghost: { select: { id: true, name: true } } },
    orderBy: { createdAt: 'asc' },
  });
  if (claims.length === 0) return [];

  const ghostIds = claims.map((claim) => claim.ghost.id);

  // Three grouped reads for all claims instead of 3 queries per claim.
  const [adders, paidCounts, splitCounts] = await Promise.all([
    db.contact.findMany({
      where: { contactId: { in: ghostIds } },
      include: { owner: { select: { name: true } } },
    }),
    db.expense.groupBy({
      by: ['paidById'],
      where: { paidById: { in: ghostIds }, deletedAt: null },
      _count: { _all: true },
    }),
    db.expenseSplit.groupBy({
      by: ['userId'],
      where: { userId: { in: ghostIds }, expense: { deletedAt: null } },
      _count: { _all: true },
    }),
  ]);

  const adderByGhost = new Map<string, string>();
  for (const contact of adders) {
    if (!adderByGhost.has(contact.contactId))
      adderByGhost.set(contact.contactId, contact.owner.name);
  }
  const paidByGhost = new Map(paidCounts.map((row) => [row.paidById, row._count._all]));
  const splitByGhost = new Map(splitCounts.map((row) => [row.userId, row._count._all]));

  return claims.map((claim) => {
    const ghostId = claim.ghost.id;
    return {
      claimId: claim.id,
      ghostName: claim.ghost.name,
      adderName: adderByGhost.get(ghostId) ?? null,
      sharedExpenseCount: (paidByGhost.get(ghostId) ?? 0) + (splitByGhost.get(ghostId) ?? 0),
    };
  });
}
