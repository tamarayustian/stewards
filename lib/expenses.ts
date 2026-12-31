import db from '@/lib/db';
import { Prisma } from '@/lib/generated/prisma/client';
import { toViewerCurrency } from '@/lib/currency-convert';
import { summarizeGroupBalances, type GroupBalances } from '@/lib/group-balances';
import { computeMemberCostShares, type MemberCostShare } from '@/lib/group-cost-share';
import { convertCentsToTarget, type GroupCurrencyRate } from '@/lib/group-currency';
import { createExpenseRateResolver, resolveGroupCurrencyRates } from '@/lib/group-currency-rates';
import {
  createCachedRateFetch,
  resolveGroupConvertedPlan,
} from '@/lib/group-converted-plan-server';
import type { GroupSettlementPlanRow } from '@/lib/group-ledger';
import {
  loadGroupLedgerData,
  loadGroupLedgersForUser,
  type GroupLedgerPaymentRow,
} from '@/lib/group-ledger-queries';
import {
  listActiveGroupPlanShares,
  type ActiveGroupPlanShare,
} from '@/lib/group-plan-share-queries';
import { isAccountBackedMember, toGroupRole, type GroupRole } from '@/lib/group-roles';
import { debtOutstandingDecimal, hasOutstandingDebt } from '@/lib/outstanding';
import { buildActivityWhere, type ActivityFilter } from '@/lib/expense-search';
import { toCents } from '@/lib/settlements';

export type BalanceSummary = {
  youOwe: Prisma.Decimal;
  youAreOwed: Prisma.Decimal;
  unsettledCount: number;
  owedCount: number;
  /** Currencies with no usable rate into the viewer's home currency. */
  unconvertedCurrencies: string[];
};

export async function getBalances(userId: string): Promise<BalanceSummary> {
  const activeExpenseWhere = {
    deletedAt: null,
    groupId: null,
  };

  // The viewer's currency is only needed for the in-memory conversion below, so
  // every read can go out in one batch instead of waiting on the user lookup.
  const [viewer, oweSplits, owedSplits, groupLedgers] = await Promise.all([
    db.user.findUnique({ where: { id: userId }, select: { currency: true } }),
    db.expenseSplit.findMany({
      where: {
        userId,
        settledAt: null,
        expense: { ...activeExpenseWhere, paidById: { not: userId } },
      },
      select: {
        amount: true,
        settledAmount: true,
        expense: { select: { currency: true, rate: true, rateToCurrency: true, paidById: true } },
      },
    }),
    db.expenseSplit.findMany({
      where: {
        settledAt: null,
        userId: { not: userId },
        expense: { ...activeExpenseWhere, paidById: userId },
      },
      select: {
        userId: true,
        amount: true,
        settledAmount: true,
        expense: { select: { currency: true, rate: true, rateToCurrency: true } },
      },
    }),
    loadGroupLedgersForUser(userId),
  ]);

  const viewerCurrency = (viewer?.currency ?? 'HKD') as string;
  const resolveRate = createExpenseRateResolver(viewerCurrency);
  const unconverted = new Set<string>();

  const resolveConverted = async (
    currency: string,
    rate: string | null,
    rateToCurrency: string | null,
    amount: Prisma.Decimal,
  ): Promise<Prisma.Decimal | null> => {
    const entry = await resolveRate(currency, { rate, rateToCurrency });
    const converted = toViewerCurrency(amount, currency, entry?.rate ?? null, viewerCurrency);
    if (converted === null) unconverted.add(currency);
    return converted;
  };

  // `settledAt: null` says "not fully settled"; the amount still owed is
  // `amount - settledAmount`. Prisma cannot compare two columns, so the
  // debt-aware predicate drops zero rows and any payer self-share: a positive
  // self-share is the payer's own bill, never money someone owes.
  const owingRows = oweSplits.filter((split) =>
    hasOutstandingDebt({
      splitUserId: userId,
      payerId: split.expense.paidById,
      amount: split.amount,
      settledAmount: split.settledAmount,
    }),
  );
  const owedRows = owedSplits.filter((split) =>
    hasOutstandingDebt({
      splitUserId: split.userId,
      payerId: userId,
      amount: split.amount,
      settledAmount: split.settledAmount,
    }),
  );

  const fetchRate = createCachedRateFetch();
  const [owingConverted, owedConverted, groupPlans] = await Promise.all([
    Promise.all(
      owingRows.map((split) =>
        resolveConverted(
          split.expense.currency,
          split.expense.rate,
          split.expense.rateToCurrency,
          debtOutstandingDecimal({
            splitUserId: userId,
            payerId: split.expense.paidById,
            amount: split.amount,
            settledAmount: split.settledAmount,
          }),
        ),
      ),
    ),
    Promise.all(
      owedRows.map((split) =>
        resolveConverted(
          split.expense.currency,
          split.expense.rate,
          split.expense.rateToCurrency,
          debtOutstandingDecimal({
            splitUserId: split.userId,
            payerId: userId,
            amount: split.amount,
            settledAmount: split.settledAmount,
          }),
        ),
      ),
    ),
    Promise.all(
      groupLedgers.map(async (group) => {
        const { converted } = await resolveGroupConvertedPlan(group, fetchRate);
        if (!converted.ok) {
          // Skip the group entirely: native fallback rows are not converted
          // viewer-currency debt. Keep missing-rate currencies visible.
          if (converted.reason === 'missing-rates') {
            for (const currency of converted.missingCurrencies) unconverted.add(currency);
          }
          return { group, rows: null };
        }
        return { group, rows: converted.plan };
      }),
    ),
  ]);
  const groupRates = await Promise.all(
    groupPlans.map(({ group, rows }) =>
      rows === null
        ? Promise.resolve(new Map<string, GroupCurrencyRate | null>())
        : resolveGroupCurrencyRates(
            group.expenses,
            viewerCurrency,
            fetchRate,
            rows.map((row) => row.currency),
          ),
    ),
  );

  let youOwe = new Prisma.Decimal(0);
  for (const converted of owingConverted) {
    if (converted !== null) youOwe = youOwe.add(converted);
  }
  let youAreOwed = new Prisma.Decimal(0);
  for (const converted of owedConverted) {
    if (converted !== null) youAreOwed = youAreOwed.add(converted);
  }

  const owedBorrowers = new Set(owedRows.map((split) => split.userId));
  let groupOwe = new Prisma.Decimal(0);
  let groupOwed = new Prisma.Decimal(0);
  let groupDebtRows = 0;

  for (const [index, { rows }] of groupPlans.entries()) {
    if (rows === null) continue;
    const rates = groupRates[index];
    for (const row of rows) {
      if (row.debtorId === userId) groupDebtRows += 1;
      if (row.creditorId === userId) owedBorrowers.add(row.debtorId);

      const convertedCents = convertCentsToTarget(
        row.amountCents,
        row.currency,
        viewerCurrency,
        rates?.get(row.currency),
      );
      if (convertedCents === null) {
        unconverted.add(row.currency);
        continue;
      }
      const converted = new Prisma.Decimal(convertedCents).div(100);
      if (row.debtorId === userId) groupOwe = groupOwe.add(converted);
      if (row.creditorId === userId) groupOwed = groupOwed.add(converted);
    }
  }

  return {
    youOwe: youOwe.add(groupOwe),
    youAreOwed: youAreOwed.add(groupOwed),
    unsettledCount: owingRows.length + groupDebtRows,
    owedCount: owedBorrowers.size,
    unconvertedCurrencies: [...unconverted].sort(),
  };
}

export type ActivityItem = {
  id: string;
  amount: Prisma.Decimal;
  currency: string;
  note: string | null;
  context: string;
  paidByName: string;
  /** The calendar day the expense happened; falls back to `createdAt` for legacy rows. */
  occurredAt: Date;
  createdAt: Date;
  isPayer: boolean;
  unsettled: boolean;
  hasSettled: boolean;
  /** What is still owed on the viewer's share; zero for a payer self-share. */
  myShare: Prisma.Decimal;
  /** The viewer's original split amount, for settled history rows. */
  shareAmount: Prisma.Decimal;
  participantCount: number;
  borrowerId: string | null;
  /** The owning group, or null for a direct expense. Group rows are history only. */
  groupId: string | null;
  /** Whether the owning group still has an open simplified plan. */
  groupOpen: boolean;
  /** The owning group is archived, so the expense itself is not editable. */
  groupArchived: boolean;
};

export type { ActivityFilter } from '@/lib/expense-search';

const activityInclude = {
  paidBy: { select: { name: true } },
  group: { select: { name: true, archivedAt: true } },
  splits: { select: { settledAmount: true, amount: true, userId: true } },
  _count: { select: { splits: true } },
} satisfies Prisma.ExpenseInclude;

const activityOrderBy = [
  { occurredAt: { sort: 'desc', nulls: 'last' } },
  { createdAt: 'desc' },
] satisfies Prisma.ExpenseOrderByWithRelationInput[];

type ActivityRow = Prisma.ExpenseGetPayload<{ include: typeof activityInclude }>;

function mapActivityItem(
  e: ActivityRow,
  userId: string,
  openGroupIds: ReadonlySet<string>,
): ActivityItem {
  const mySplit = e.splits.find((s) => s.userId === userId);
  // A positive self-share is the payer's own bill: display history only, never
  // a debt and never something to settle.
  const myShare = mySplit
    ? debtOutstandingDecimal({
        splitUserId: userId,
        payerId: e.paidById,
        amount: mySplit.amount,
        settledAmount: mySplit.settledAmount,
      })
    : new Prisma.Decimal(0);
  const isPayer = e.paidById === userId;
  const unsettledBorrowers = e.splits.filter(
    (s) =>
      s.userId !== e.paidById &&
      hasOutstandingDebt({
        splitUserId: s.userId,
        payerId: e.paidById,
        amount: s.amount,
        settledAmount: s.settledAmount,
      }),
  );
  const isGroup = e.groupId !== null;
  const groupOpen = e.groupId !== null && openGroupIds.has(e.groupId);
  const hasSettled = isGroup
    ? false
    : isPayer
      ? e.splits.some((s) => s.userId !== userId && s.settledAmount.gt(0))
      : mySplit !== undefined;
  const unsettled = isGroup ? groupOpen : isPayer ? unsettledBorrowers.length > 0 : myShare.gt(0);
  const borrowerId =
    !isGroup && unsettledBorrowers.length === 1 ? unsettledBorrowers[0].userId : null;

  return {
    id: e.id,
    amount: e.amount,
    currency: e.currency,
    note: e.note,
    context: e.group?.name ?? 'Direct',
    paidByName: e.paidBy.name,
    occurredAt: e.occurredAt ?? e.createdAt,
    createdAt: e.createdAt,
    isPayer,
    unsettled,
    hasSettled,
    myShare,
    shareAmount: mySplit ? mySplit.amount : new Prisma.Decimal(0),
    participantCount: e._count.splits,
    borrowerId,
    groupId: e.groupId,
    groupOpen,
    groupArchived: e.group?.archivedAt != null,
  };
}

async function mapActivityItems(expenses: ActivityRow[], userId: string): Promise<ActivityItem[]> {
  const groupIds = new Set<string>();
  for (const expense of expenses) {
    if (expense.groupId !== null) groupIds.add(expense.groupId);
  }

  const openGroupIds = new Set<string>();
  if (groupIds.size > 0) {
    const ledgers = await loadGroupLedgersForUser(userId);
    const fetchRate = createCachedRateFetch();
    await Promise.all(
      ledgers
        .filter((ledger) => groupIds.has(ledger.id))
        .map(async (ledger) => {
          const { converted } = await resolveGroupConvertedPlan(ledger, fetchRate);
          const isOpen = converted.ok ? converted.plan.length > 0 : converted.nativePlan.length > 0;
          if (isOpen) openGroupIds.add(ledger.id);
        }),
    );
  }

  return expenses.map((expense) => mapActivityItem(expense, userId, openGroupIds));
}

export async function getActivity(
  userId: string,
  filter: ActivityFilter = 'all',
  take = 20,
  groupId?: string,
): Promise<ActivityItem[]> {
  const expenses = await db.expense.findMany({
    where: buildActivityWhere(userId, filter, groupId ? { group: groupId } : {}),
    include: activityInclude,
    orderBy: activityOrderBy,
    take,
  });

  return mapActivityItems(expenses, userId);
}

export type ActivityCounts = Record<ActivityFilter, number>;

export type ActivityPage = {
  items: ActivityItem[];
  counts: ActivityCounts;
  total: number;
  group: string;
  groups: { id: string; name: string }[];
};

export async function listGroupOptions(
  userId: string,
): Promise<{ id: string; name: string; sharedCurrency: string }[]> {
  return db.group.findMany({
    where: { deletedAt: null, members: { some: { userId } } },
    select: { id: true, name: true, sharedCurrency: true },
    orderBy: { name: 'asc' },
  });
}

export async function getActivityPage(
  userId: string,
  options: { q?: string; group?: string; filter?: ActivityFilter; take?: number } = {},
): Promise<ActivityPage> {
  const { q = '', group = 'all', filter = 'all', take = 50 } = options;
  const groups = await listGroupOptions(userId);
  const resolvedGroup =
    group === 'all' || group === 'direct'
      ? group
      : groups.some((option) => option.id === group)
        ? group
        : 'all';
  const filters: ActivityFilter[] = ['all', 'owe', 'owed', 'paid'];
  const [expenses, counts] = await Promise.all([
    db.expense.findMany({
      where: buildActivityWhere(userId, filter, { q, group: resolvedGroup }),
      include: activityInclude,
      orderBy: activityOrderBy,
      take,
    }),
    Promise.all(
      filters.map((status) =>
        db.expense.count({
          where: buildActivityWhere(userId, status, { q, group: resolvedGroup }),
        }),
      ),
    ),
  ]);
  const countsByFilter = Object.fromEntries(
    filters.map((status, index) => [status, counts[index]]),
  ) as ActivityCounts;

  return {
    items: await mapActivityItems(expenses, userId),
    counts: countsByFilter,
    total: countsByFilter[filter],
    group: resolvedGroup,
    groups,
  };
}

export async function hasAnyActivity(userId: string): Promise<boolean> {
  const count = await db.expense.count({
    where: {
      deletedAt: null,
      AND: [
        { OR: [{ groupId: null }, { group: { deletedAt: null } }] },
        { OR: [{ paidById: userId }, { splits: { some: { userId } } }] },
      ],
    },
  });
  return count > 0;
}

export type GroupSummary = {
  id: string;
  name: string;
  sharedCurrency: string;
  archived: boolean;
  memberCount: number;
  joinedAt: Date;
  /** Simplified plan rows across the group's currencies. */
  openTransferCount: number;
  /** Alias kept for existing callers until the UI reads openTransferCount. */
  unsettledCount: number;
  viewerRole: GroupRole;
  members: { id: string; name: string; role: GroupRole }[];
};

export async function listGroups(userId: string): Promise<GroupSummary[]> {
  const [memberships, ledgers] = await Promise.all([
    db.groupMember.findMany({
      where: { userId, group: { deletedAt: null } },
      include: {
        group: {
          include: {
            members: { include: { user: { select: { id: true, name: true } } } },
          },
        },
      },
      orderBy: { joinedAt: 'desc' },
    }),
    loadGroupLedgersForUser(userId),
  ]);

  const fetchRate = createCachedRateFetch();
  const resolved = await Promise.all(
    ledgers.map(async (ledger) => ({
      id: ledger.id,
      converted: (await resolveGroupConvertedPlan(ledger, fetchRate)).converted,
    })),
  );
  const openTransfers = new Map(
    resolved.map(({ id, converted }) => [
      id,
      converted.ok ? converted.plan.length : converted.nativePlan.length,
    ]),
  );

  return memberships.map((m) => {
    const openTransferCount = openTransfers.get(m.group.id) ?? 0;
    return {
      id: m.group.id,
      name: m.group.name,
      sharedCurrency: m.group.sharedCurrency,
      archived: m.group.archivedAt !== null,
      memberCount: m.group.members.length,
      joinedAt: m.joinedAt,
      openTransferCount,
      unsettledCount: openTransferCount,
      viewerRole: toGroupRole(m.role),
      members: m.group.members.map((member) => ({
        id: member.user.id,
        name: member.user.name,
        role: toGroupRole(member.role),
      })),
    };
  });
}

export type GroupInviteSummary = {
  id: string;
  email: string;
  status: string;
  inviterName: string;
  createdAt: Date;
};

export type GroupDetail = {
  id: string;
  name: string;
  description: string | null;
  archivedAt: Date | null;
  viewerRole: GroupRole;
  members: { id: string; name: string; role: GroupRole }[];
  /** Members the viewer can hand ownership to. Names only: emails stay server-side. */
  transferTargets: { id: string; name: string }[];
  invites: GroupInviteSummary[];
  expenseCount: number;
  openTransferCount: number;
  /** Alias kept for existing callers until the UI reads openTransferCount. */
  unsettledCount: number;
  sharedCurrency: string;
  /** Resolved conversion rates into sharedCurrency keyed by source currency. */
  rates: Record<string, GroupCurrencyRate | null>;
  /** Alias for `rates`, kept alongside the explicit currency name. */
  sharedCurrencyRates: Record<string, GroupCurrencyRate | null>;
  /** Alias kept for existing callers until the UI reads sharedCurrency. */
  viewerCurrency: string;
  balances: GroupBalances;
  /** Canonical converted plan in sharedCurrency, or null when unavailable. */
  convertedPlan: GroupSettlementPlanRow[] | null;
  /** Native per-currency expense plan, read-only reference. */
  nativePlan: GroupSettlementPlanRow[];
  convertedPlanMissingCurrencies: string[];
  convertedPlanNonSharedPaymentCurrencies: string[];
  convertedPlanUnavailableReason: 'missing-rates' | 'non-shared-payments' | null;
  /** Why converted member balances are unavailable, or null when available. */
  balancesUnavailableReason: 'missing-rates' | 'non-shared-payments' | null;
  canonicalPlanIsIdentity: boolean;
  hasViewToggle: boolean;
  /** Canonical plan alias for existing callers. */
  plan: GroupSettlementPlanRow[];
  payments: GroupLedgerPaymentRow[];
  /** Active share links created by the viewer for this group. */
  sharedPlanLinks: ActiveGroupPlanShare[];
  /** Each member's personal cost share (their splits, including payer self-shares). */
  memberCostShares: Map<string, MemberCostShare>;
};

export async function getGroup(groupId: string, userId: string): Promise<GroupDetail | null> {
  const [group, ledgerData, sharedPlanLinks] = await Promise.all([
    db.group.findFirst({
      where: { id: groupId, deletedAt: null, members: { some: { userId } } },
      include: {
        members: {
          include: { user: { select: { id: true, name: true, email: true, deletedAt: true } } },
        },
        invites: {
          include: { inviter: { select: { name: true } } },
          orderBy: { createdAt: 'desc' },
        },
      },
    }),
    loadGroupLedgerData(db, groupId),
    listActiveGroupPlanShares(groupId, userId),
  ]);
  if (!group || !ledgerData) return null;

  const sharedCurrency = group.sharedCurrency || ledgerData.sharedCurrency;
  const { converted, rates: ratesMap } = await resolveGroupConvertedPlan({
    ...ledgerData,
    sharedCurrency,
  });
  const rates: Record<string, GroupCurrencyRate | null> = {};
  for (const [currency, entry] of ratesMap) rates[currency] = entry;
  const viewerMembership = group.members.find((m) => m.userId === userId);
  const members = group.members.map((m) => ({
    id: m.user.id,
    name: m.user.name,
    role: toGroupRole(m.role),
  }));

  // Ownership can only move to a real account: a ghost contact has no email and
  // a soft-deleted user cannot sign in, so either would leave the group ownerless.
  const transferTargets = group.members
    .filter((m) => m.userId !== userId && isAccountBackedMember(m.user))
    .map((m) => ({ id: m.user.id, name: m.user.name }));

  const convertedPlan = converted.ok ? converted.plan : null;
  const nativePlan = converted.nativePlan;
  const plan = convertedPlan ?? [];
  const openTransferCount = convertedPlan ? convertedPlan.length : nativePlan.length;
  const convertedPositions = converted.ok
    ? (converted.positions.get(sharedCurrency) ?? new Map<string, number>())
    : null;
  const balancesUnavailableReason = converted.ok ? null : converted.reason;
  const memberCostShares = computeMemberCostShares({
    expenses: ledgerData.snapshotExpenses.map((expense) => ({
      currency: expense.currency,
      splits: expense.splits.map((split) => ({
        memberId: split.userId,
        amountCents: toCents(split.amount),
      })),
    })),
    memberIds: members.map((member) => member.id),
    sharedCurrency,
    rates: ratesMap,
  });

  return {
    id: group.id,
    name: group.name,
    description: group.description,
    archivedAt: group.archivedAt,
    viewerRole: toGroupRole(viewerMembership?.role),
    members,
    transferTargets,
    invites: group.invites.map((i) => ({
      id: i.id,
      email: i.email,
      status: i.status,
      inviterName: i.inviter.name,
      createdAt: i.createdAt,
    })),
    expenseCount: ledgerData.expenses.length,
    openTransferCount,
    unsettledCount: openTransferCount,
    sharedCurrency,
    rates,
    sharedCurrencyRates: rates,
    viewerCurrency: sharedCurrency,
    balances: summarizeGroupBalances(
      ledgerData.expenses,
      userId,
      sharedCurrency,
      ratesMap,
      convertedPositions,
      balancesUnavailableReason,
    ),
    convertedPlan,
    nativePlan,
    convertedPlanMissingCurrencies: converted.ok ? [] : converted.missingCurrencies,
    convertedPlanNonSharedPaymentCurrencies: converted.ok
      ? []
      : converted.nonSharedPaymentCurrencies,
    convertedPlanUnavailableReason: converted.ok ? null : converted.reason,
    balancesUnavailableReason,
    canonicalPlanIsIdentity: converted.isIdentity,
    hasViewToggle: !converted.isIdentity,
    plan,
    payments: ledgerData.payments,
    sharedPlanLinks,
    memberCostShares,
  };
}

export async function listUsersForDirect(userId: string) {
  const rows = await db.contact.findMany({
    where: { ownerId: userId, contact: { deletedAt: null } },
    include: { contact: { select: { id: true, name: true } } },
    orderBy: { contact: { name: 'asc' } },
  });
  return rows.map((r) => ({ id: r.contact.id, name: r.contact.name }));
}

export type ContactSummary = {
  id: string;
  name: string;
  email: string | null;
  isRegistered: boolean;
};

export async function listContacts(userId: string): Promise<ContactSummary[]> {
  const rows = await db.contact.findMany({
    where: { ownerId: userId, contact: { deletedAt: null } },
    include: { contact: { select: { id: true, name: true, email: true, isRegistered: true } } },
    orderBy: { contact: { name: 'asc' } },
  });
  return rows.map((r) => ({
    id: r.contact.id,
    name: r.contact.name,
    email: r.contact.email,
    isRegistered: r.contact.isRegistered,
  }));
}
