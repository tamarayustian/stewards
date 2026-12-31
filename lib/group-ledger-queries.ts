import db from '@/lib/db';
import type { Prisma } from '@/lib/generated/prisma/client';

import type { GroupExpenseRow } from './group-balances';
import { buildGroupLedger, type GroupLedger } from './group-ledger';
import type { GroupPlanShareExpense } from './group-plan-share';

export type GroupLedgerClient = Prisma.TransactionClient | typeof db;

export type GroupLedgerPaymentRow = {
  id: string;
  fromUserId: string;
  toUserId: string;
  amount: Prisma.Decimal;
  currency: string;
  occurredAt: Date;
  note: string | null;
  createdById: string | null;
};

export type GroupLedgerData = {
  id: string;
  name: string;
  sharedCurrency: string;
  archivedAt: Date | null;
  names: Map<string, string>;
  memberIds: string[];
  ledger: GroupLedger;
  expenses: GroupExpenseRow[];
  snapshotExpenses: GroupPlanShareExpense[];
  payments: GroupLedgerPaymentRow[];
};

const groupLedgerSelect = {
  id: true,
  name: true,
  sharedCurrency: true,
  archivedAt: true,
  members: {
    select: { userId: true, user: { select: { name: true } } },
    orderBy: [{ joinedAt: 'asc' }, { userId: 'asc' }],
  },
  expenses: {
    where: { deletedAt: null },
    select: {
      amount: true,
      currency: true,
      rate: true,
      rateToCurrency: true,
      paidById: true,
      note: true,
      occurredAt: true,
      createdAt: true,
      splits: { select: { userId: true, amount: true } },
    },
  },
  settlements: {
    where: { deletedAt: null },
    select: {
      id: true,
      fromUserId: true,
      toUserId: true,
      amount: true,
      currency: true,
      occurredAt: true,
      note: true,
      createdById: true,
    },
    orderBy: { occurredAt: 'desc' },
  },
} satisfies Prisma.GroupSelect;

type GroupLedgerGroupRow = Prisma.GroupGetPayload<{ select: typeof groupLedgerSelect }>;

function referencedUserIds(group: GroupLedgerGroupRow): string[] {
  const ids = new Set<string>();
  for (const member of group.members) ids.add(member.userId);
  for (const expense of group.expenses) {
    ids.add(expense.paidById);
    for (const split of expense.splits) ids.add(split.userId);
  }
  for (const payment of group.settlements) {
    ids.add(payment.fromUserId);
    ids.add(payment.toUserId);
    if (payment.createdById) ids.add(payment.createdById);
  }
  return [...ids];
}

async function resolveNames(
  client: GroupLedgerClient,
  groups: GroupLedgerGroupRow[],
): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const missing = new Set<string>();

  for (const group of groups) {
    for (const member of group.members) names.set(member.userId, member.user.name);
  }
  for (const group of groups) {
    for (const id of referencedUserIds(group)) {
      if (!names.has(id)) missing.add(id);
    }
  }

  if (missing.size > 0) {
    const rows = await client.user.findMany({
      where: { id: { in: [...missing] } },
      select: { id: true, name: true },
    });
    for (const row of rows) names.set(row.id, row.name);
  }

  return names;
}

function assembleGroup(group: GroupLedgerGroupRow, names: Map<string, string>): GroupLedgerData {
  const ledger = buildGroupLedger({
    expenses: group.expenses,
    payments: group.settlements,
    names,
  });

  return {
    id: group.id,
    name: group.name,
    sharedCurrency: group.sharedCurrency,
    archivedAt: group.archivedAt,
    names: new Map(names),
    memberIds: group.members.map((member) => member.userId),
    ledger,
    expenses: group.expenses.map((expense) => ({
      amount: expense.amount,
      currency: expense.currency,
      rate: expense.rate,
      rateToCurrency: expense.rateToCurrency,
      createdAt: expense.createdAt,
    })),
    snapshotExpenses: group.expenses.map((expense) => ({
      note: expense.note,
      occurredAt: expense.occurredAt,
      createdAt: expense.createdAt,
      currency: expense.currency,
      amount: expense.amount,
      paidById: expense.paidById,
      splits: expense.splits.map((split) => ({ userId: split.userId, amount: split.amount })),
    })),
    payments: group.settlements.map((payment) => ({
      id: payment.id,
      fromUserId: payment.fromUserId,
      toUserId: payment.toUserId,
      amount: payment.amount,
      currency: payment.currency,
      occurredAt: payment.occurredAt,
      note: payment.note,
      createdById: payment.createdById,
    })),
  };
}

/**
 * Batch-loads every active group the viewer belongs to and builds its
 * simplified ledger. Missing user names (members who left or ghosts) are
 * resolved in one extra query, never per group.
 */
export async function loadGroupLedgersForUser(userId: string): Promise<GroupLedgerData[]> {
  const groups = await db.group.findMany({
    where: { deletedAt: null, members: { some: { userId } } },
    select: groupLedgerSelect,
    orderBy: { name: 'asc' },
  });
  if (groups.length === 0) return [];

  const names = await resolveNames(db, groups);
  return groups.map((group) => assembleGroup(group, names));
}

/**
 * Loads one active group's ledger on the caller's Prisma client or transaction.
 * Pass `memberId` for unlocked prefetches so non-members cannot trigger work for
 * a group they cannot see. Locking/authorization remains the caller's job.
 */
export async function loadGroupLedgerData(
  client: GroupLedgerClient,
  groupId: string,
  options: { memberId?: string } = {},
): Promise<GroupLedgerData | null> {
  const group = await client.group.findFirst({
    where: {
      id: groupId,
      deletedAt: null,
      ...(options.memberId ? { members: { some: { userId: options.memberId } } } : {}),
    },
    select: groupLedgerSelect,
  });
  if (!group) return null;

  const names = await resolveNames(client, [group]);
  return assembleGroup(group, names);
}
