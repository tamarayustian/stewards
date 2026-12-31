import { beforeEach, describe, expect, it, vi } from 'vitest';

import { Prisma } from '@/lib/generated/prisma/client';
import { fetchExchangeRateServer } from '@/lib/rates-server';
import { activityRowActions } from './activity-actions';
import { getActivity, getBalances, getGroup, listGroups } from './expenses';

vi.mock('@/lib/rates-server', () => ({ fetchExchangeRateServer: vi.fn() }));

/**
 * A stand-in for `@/lib/db`.
 *
 * The balance and activity reads are queries, not pure functions, so the tests
 * score the where clauses the production code passes in: equality, `null`,
 * `not`, numeric `gt`/`lte`, nested relations and `some`/`none`/`every`.
 * Rows are seeded through `seedExpense`, which keeps the flat split rows and the
 * expense rows (the activity read) in sync.
 */
const fake = vi.hoisted(() => {
  type Row = Record<string, unknown>;
  type Query = { model: 'expense' | 'expenseSplit' | 'group' | 'groupMember'; where: Row };

  const state = {
    users: [] as Row[],
    expenses: [] as Row[],
    splits: [] as Row[],
    groups: [] as Row[],
    groupMembers: [] as Row[],
    planShares: [] as Row[],
    queries: [] as Query[],
  };

  const OPERATORS = new Set(['not', 'in', 'gt', 'gte', 'lt', 'lte']);

  function compare(value: unknown, condition: Row): boolean {
    // A bare scalar (e.g. the target of `not`) is an equality check.
    if (condition === null || typeof condition !== 'object' || condition instanceof Date) {
      return value === condition;
    }
    return Object.entries(condition).every(([operator, target]) => {
      switch (operator) {
        case 'not':
          return !compare(value, target as Row);
        case 'in':
          return (target as unknown[]).includes(value);
        case 'gt':
          return Number(value) > Number(target);
        case 'gte':
          return Number(value) >= Number(target);
        case 'lt':
          return Number(value) < Number(target);
        case 'lte':
          return Number(value) <= Number(target);
        default:
          return false;
      }
    });
  }

  // Prisma's nested `where: { deletedAt: null }` hides soft-deleted relations.
  function activeGroup(group: Row): Row {
    const active = (rows: unknown) =>
      Array.isArray(rows)
        ? (rows as Row[]).filter((row) => (row.deletedAt ?? null) === null)
        : rows;
    return {
      ...group,
      ...('expenses' in group ? { expenses: active(group.expenses) } : {}),
      ...('settlements' in group ? { settlements: active(group.settlements) } : {}),
    };
  }

  function matches(row: Row, where: Row): boolean {
    return Object.entries(where).every(([key, condition]) => {
      if (key === 'OR') return (condition as Row[]).some((branch) => matches(row, branch));
      if (key === 'AND') return (condition as Row[]).every((branch) => matches(row, branch));

      const value = row[key];
      if (condition !== null && typeof condition === 'object' && !(condition instanceof Date)) {
        const nested = condition as Row;
        if ('some' in nested || 'none' in nested || 'every' in nested) {
          const list: unknown[] = Array.isArray(value) ? value : [];
          if ('some' in nested)
            return list.some((item) => matches(item as Row, nested.some as Row));
          if ('none' in nested)
            return list.every((item) => !matches(item as Row, nested.none as Row));
          return list.every((item) => matches(item as Row, nested.every as Row));
        }
        if (Object.keys(nested).some((operator) => OPERATORS.has(operator))) {
          return compare(value, nested);
        }
        return typeof value === 'object' && value !== null && matches(value as Row, nested);
      }
      return value === condition;
    });
  }

  const db = {
    user: {
      findUnique: async ({ where }: { where: Row }) =>
        state.users.find((user) => matches(user, where)) ?? null,
      findMany: async ({ where }: { where: Row }) =>
        state.users.filter((user) => matches(user, where)),
    },
    expenseSplit: {
      findMany: async ({ where }: { where: Row }) => {
        state.queries.push({ model: 'expenseSplit', where });
        return state.splits.filter((split) => matches(split, where));
      },
    },
    expense: {
      findMany: async ({ where }: { where: Row }) => {
        state.queries.push({ model: 'expense', where });
        return state.expenses.filter((expense) => matches(expense, where));
      },
      count: async ({ where }: { where: Row }) =>
        state.expenses.filter((expense) => matches(expense, where)).length,
    },
    group: {
      findMany: async ({ where }: { where: Row }) => {
        state.queries.push({ model: 'group', where });
        return state.groups.filter((group) => matches(activeGroup(group), where)).map(activeGroup);
      },
      findFirst: async ({ where }: { where: Row }) => {
        const group = state.groups.find((row) => matches(activeGroup(row), where));
        return group ? activeGroup(group) : null;
      },
    },
    groupMember: {
      findMany: async ({ where }: { where: Row }) => {
        state.queries.push({ model: 'groupMember', where });
        return state.groupMembers.filter((member) => matches(member, where));
      },
    },
    groupPlanShare: {
      findMany: async ({ where }: { where: Row }) =>
        state.planShares.filter((share) => matches(share, where)),
    },
  };

  return { state, db };
});

vi.mock('@/lib/db', () => ({ default: fake.db }));

const dec = (value: string) => new Prisma.Decimal(value);

const ME = 'u-me';
const ALEX = 'u-alex';
const SAM = 'u-sam';
const LEE = 'u-lee';
const NAMES: Record<string, string> = {
  [ME]: 'Me',
  [ALEX]: 'Alex',
  [SAM]: 'Sam',
  [LEE]: 'Lee',
};

const date = new Date('2026-11-01T00:00:00Z');

function seedUser(id: string, currency = 'HKD') {
  fake.state.users.push({ id, name: NAMES[id] ?? id, currency, deletedAt: null });
}

function seedExpense(input: {
  id: string;
  payerId: string;
  amount: string;
  currency?: string;
  rate?: string | null;
  rateToCurrency?: string | null;
  splits: { userId: string; amount: string; settledAmount?: string }[];
}) {
  const currency = input.currency ?? 'HKD';
  const splits = input.splits.map((split, index) => ({
    id: `${input.id}-split-${index}`,
    userId: split.userId,
    amount: dec(split.amount),
    settledAmount: dec(split.settledAmount ?? '0'),
  }));
  const expense = {
    id: input.id,
    amount: dec(input.amount),
    currency,
    rate: input.rate ?? null,
    rateToCurrency: input.rateToCurrency ?? null,
    note: null as string | null,
    paidById: input.payerId,
    paidBy: { name: NAMES[input.payerId] ?? input.payerId },
    groupId: null as string | null,
    group: null as { name: string; archivedAt: Date | null } | null,
    occurredAt: date,
    createdAt: date,
    deletedAt: null as Date | null,
    splits,
    _count: { splits: splits.length },
  };
  fake.state.expenses.push(expense);
  for (const split of splits) {
    fake.state.splits.push({
      ...split,
      settledAt: null as Date | null,
      expense: {
        id: expense.id,
        amount: expense.amount,
        currency: expense.currency,
        rate: expense.rate,
        rateToCurrency: expense.rateToCurrency,
        note: expense.note,
        paidById: expense.paidById,
        groupId: expense.groupId,
        group: expense.group,
        occurredAt: expense.occurredAt,
        createdAt: expense.createdAt,
        deletedAt: expense.deletedAt,
      },
    });
  }
}

function seedGroup(input: {
  id: string;
  name: string;
  sharedCurrency?: string;
  archivedAt?: Date | null;
  members: { userId: string; role?: string }[];
  expenses?: {
    id?: string;
    payerId: string;
    amount: string;
    currency?: string;
    rate?: string | null;
    rateToCurrency?: string | null;
    createdAt?: Date;
    deletedAt?: Date | null;
    splits: { userId: string; amount: string }[];
  }[];
  settlements?: {
    id?: string;
    fromUserId: string;
    toUserId: string;
    amount: string;
    currency?: string;
    occurredAt?: Date;
    note?: string | null;
  }[];
}) {
  const archivedAt = input.archivedAt ?? null;
  const members = input.members.map((member) => ({
    userId: member.userId,
    role: member.role ?? 'member',
    user: {
      id: member.userId,
      name: NAMES[member.userId] ?? member.userId,
      email: `${member.userId}@example.com`,
      deletedAt: null,
    },
  }));
  const expenses = (input.expenses ?? []).map((expense, index) => {
    const splits = expense.splits.map((split, splitIndex) => ({
      id: `${input.id}-expense-${index}-split-${splitIndex}`,
      userId: split.userId,
      amount: dec(split.amount),
      settledAmount: dec('0'),
      settledAt: null,
    }));
    return {
      id: expense.id ?? `${input.id}-expense-${index}`,
      amount: dec(expense.amount),
      currency: expense.currency ?? 'HKD',
      rate: expense.rate ?? null,
      rateToCurrency: expense.rateToCurrency ?? null,
      note: null as string | null,
      paidById: expense.payerId,
      paidBy: { name: NAMES[expense.payerId] ?? expense.payerId },
      groupId: input.id,
      group: { name: input.name, archivedAt, deletedAt: null as Date | null },
      occurredAt: expense.createdAt ?? date,
      createdAt: expense.createdAt ?? date,
      deletedAt: expense.deletedAt ?? (null as Date | null),
      splits,
      _count: { splits: splits.length },
    };
  });
  const settlements = (input.settlements ?? []).map((settlement, index) => ({
    id: settlement.id ?? `${input.id}-payment-${index}`,
    fromUserId: settlement.fromUserId,
    toUserId: settlement.toUserId,
    amount: dec(settlement.amount),
    currency: settlement.currency ?? 'HKD',
    occurredAt: settlement.occurredAt ?? date,
    note: settlement.note ?? null,
    groupId: input.id,
    deletedAt: null as Date | null,
  }));
  const group = {
    id: input.id,
    name: input.name,
    sharedCurrency: input.sharedCurrency ?? 'HKD',
    description: null as string | null,
    archivedAt,
    deletedAt: null as Date | null,
    members,
    expenses,
    settlements,
    invites: [] as {
      id: string;
      email: string;
      status: string;
      inviter: { name: string };
      createdAt: Date;
    }[],
  };
  fake.state.groups.push(group);
  for (const expense of expenses) fake.state.expenses.push(expense);
  for (const member of members) {
    fake.state.groupMembers.push({
      userId: member.userId,
      role: member.role,
      joinedAt: date,
      group,
    });
  }
}

beforeEach(() => {
  fake.state.users.length = 0;
  fake.state.expenses.length = 0;
  fake.state.splits.length = 0;
  fake.state.groups.length = 0;
  fake.state.groupMembers.length = 0;
  fake.state.planShares.length = 0;
  fake.state.queries.length = 0;
  vi.mocked(fetchExchangeRateServer).mockReset();
  seedUser(ME);
  seedUser(ALEX);
  seedUser(SAM);
  seedUser(LEE);
});

describe('getBalances', () => {
  it('ignores positive payer self-shares while converting real debts at the stored rate', async () => {
    // USD lunch Alex paid: the viewer owes a part-paid 60 - 20 = 40, and Alex's
    // own 40 is a self-share that must never become a debt.
    seedExpense({
      id: 'me-owes-usd',
      payerId: ALEX,
      amount: '100.00',
      currency: 'USD',
      rate: '7.8',
      rateToCurrency: 'HKD',
      splits: [
        { userId: ME, amount: '60.00', settledAmount: '20.00' },
        { userId: ALEX, amount: '40.00' },
      ],
    });
    // JPY dinner the viewer paid: Alex owes 500, the viewer's own 500 is a
    // self-share and contributes nothing to "you are owed".
    seedExpense({
      id: 'alex-owes-jpy',
      payerId: ME,
      amount: '1000',
      currency: 'JPY',
      rate: '0.05',
      rateToCurrency: 'HKD',
      splits: [
        { userId: ALEX, amount: '500' },
        { userId: ME, amount: '500' },
      ],
    });

    const balances = await getBalances(ME);

    expect(balances.youOwe.toFixed(2)).toBe('312.00');
    expect(balances.youAreOwed.toFixed(2)).toBe('25.00');
    expect(balances.unsettledCount).toBe(1);
    expect(balances.owedCount).toBe(1);
  });

  it('adds nothing for an expense whose only split is the payer self-share', async () => {
    seedExpense({
      id: 'self-only',
      payerId: ME,
      amount: '92.01',
      splits: [{ userId: ME, amount: '92.01' }],
    });

    const balances = await getBalances(ME);

    expect(balances.youOwe.toFixed(2)).toBe('0.00');
    expect(balances.youAreOwed.toFixed(2)).toBe('0.00');
    expect(balances.unsettledCount).toBe(0);
    expect(balances.owedCount).toBe(0);
  });

  it('keeps both query directions scoped to the opposite payer and direct expenses', async () => {
    await getBalances(ME);

    const splitQueries = fake.state.queries
      .filter((query) => query.model === 'expenseSplit')
      .map((query) => query.where);

    expect(splitQueries).toEqual([
      expect.objectContaining({
        userId: ME,
        expense: expect.objectContaining({ groupId: null, paidById: { not: ME } }),
      }),
      expect.objectContaining({
        userId: { not: ME },
        expense: expect.objectContaining({ groupId: null, paidById: ME }),
      }),
    ]);
  });

  it('adds simplified group plan rows converted to viewer currency', async () => {
    seedGroup({
      id: 'trip',
      name: 'Trip',
      members: [{ userId: ME }, { userId: ALEX }, { userId: SAM }],
      expenses: [
        {
          payerId: SAM,
          amount: '100.00',
          currency: 'USD',
          rate: '7.8',
          rateToCurrency: 'HKD',
          splits: [
            { userId: ME, amount: '25' },
            { userId: ALEX, amount: '25' },
            { userId: SAM, amount: '50' },
          ],
        },
      ],
      settlements: [{ fromUserId: ME, toUserId: SAM, amount: '39', currency: 'HKD' }],
    });

    const balances = await getBalances(ME);

    // Me owes 25 USD of the bill (195 HKD), less a 39 HKD group payment = 156 HKD.
    expect(balances.youOwe.toFixed(2)).toBe('156.00');
    expect(balances.youAreOwed.toFixed(2)).toBe('0.00');
    expect(balances.unsettledCount).toBe(1);
    expect(balances.owedCount).toBe(0);
  });

  it('uses the fallback lookup when a direct stored rate targets another currency', async () => {
    seedExpense({
      id: 'me-owes-usd',
      payerId: ALEX,
      amount: '100.00',
      currency: 'USD',
      rate: '7.8',
      rateToCurrency: 'EUR',
      splits: [
        { userId: ME, amount: '10.00' },
        { userId: ALEX, amount: '90.00' },
      ],
    });
    vi.mocked(fetchExchangeRateServer).mockResolvedValue({ rate: 7.9 });

    const balances = await getBalances(ME);

    expect(fetchExchangeRateServer).toHaveBeenCalledWith('USD', 'HKD');
    expect(balances.youOwe.toFixed(2)).toBe('79.00');
    expect(balances.unconvertedCurrencies).toEqual([]);
  });

  it('never fakes 1:1 when a direct foreign rate cannot resolve', async () => {
    seedExpense({
      id: 'me-owes-usd',
      payerId: ALEX,
      amount: '100.00',
      currency: 'USD',
      splits: [
        { userId: ME, amount: '10.00' },
        { userId: ALEX, amount: '90.00' },
      ],
    });
    vi.mocked(fetchExchangeRateServer).mockResolvedValue({ error: 'offline' });

    const balances = await getBalances(ME);

    expect(balances.youOwe.toFixed(2)).toBe('0.00');
    expect(balances.unsettledCount).toBe(1);
    expect(balances.unconvertedCurrencies).toEqual(['USD']);
  });

  it('does not use a group-shared-currency rate as the viewer conversion rate', async () => {
    seedUser(ME, 'USD');
    seedGroup({
      id: 'trip',
      name: 'Trip',
      sharedCurrency: 'USD',
      members: [{ userId: ME }, { userId: ALEX }],
      expenses: [
        {
          payerId: ALEX,
          amount: '100.00',
          currency: 'USD',
          rate: '7.8',
          rateToCurrency: 'USD',
          splits: [
            { userId: ME, amount: '50' },
            { userId: ALEX, amount: '50' },
          ],
        },
      ],
    });
    vi.mocked(fetchExchangeRateServer).mockResolvedValue({ rate: 7.7 });

    const balances = await getBalances(ME);

    expect(fetchExchangeRateServer).toHaveBeenCalledWith('USD', 'HKD');
    expect(balances.youOwe.toFixed(2)).toBe('385.00');
    expect(balances.unconvertedCurrencies).toEqual([]);
  });

  it('omits a group plan row when its foreign rate is unavailable', async () => {
    seedGroup({
      id: 'trip',
      name: 'Trip',
      sharedCurrency: 'USD',
      members: [{ userId: ME }, { userId: ALEX }],
      expenses: [
        {
          payerId: ALEX,
          amount: '100.00',
          currency: 'EUR',
          splits: [
            { userId: ME, amount: '50' },
            { userId: ALEX, amount: '50' },
          ],
        },
      ],
    });
    vi.mocked(fetchExchangeRateServer).mockResolvedValue({ error: 'offline' });

    const balances = await getBalances(ME);

    expect(balances.youOwe.toFixed(2)).toBe('0.00');
    expect(balances.unsettledCount).toBe(0);
    expect(balances.unconvertedCurrencies).toEqual(['EUR']);
  });

  it('uses the canonical converted plan for group balances', async () => {
    seedGroup({
      id: 'trip',
      name: 'Trip',
      members: [{ userId: ME }, { userId: ALEX }, { userId: SAM }],
      expenses: [
        {
          payerId: ALEX,
          amount: '100.00',
          currency: 'USD',
          rate: '7.8',
          rateToCurrency: 'HKD',
          splits: [
            { userId: ME, amount: '50' },
            { userId: ALEX, amount: '50' },
          ],
        },
        {
          payerId: ME,
          amount: '390.00',
          currency: 'HKD',
          splits: [
            { userId: ALEX, amount: '195' },
            { userId: ME, amount: '195' },
          ],
        },
      ],
    });

    const balances = await getBalances(ME);

    // Native rows cancel across currencies: ME owes ALEX 195 HKD net, not 390/195 both ways.
    expect(balances.youOwe.toFixed(2)).toBe('195.00');
    expect(balances.youAreOwed.toFixed(2)).toBe('0.00');
    expect(balances.unsettledCount).toBe(1);
    expect(balances.owedCount).toBe(0);
    expect(balances.unconvertedCurrencies).toEqual([]);
  });

  it('omits a converted group plan row when its shared-currency conversion is unavailable', async () => {
    seedUser(ME, 'HKD');
    seedGroup({
      id: 'trip',
      name: 'Trip',
      sharedCurrency: 'USD',
      members: [{ userId: ME }, { userId: ALEX }],
      expenses: [
        {
          payerId: ALEX,
          amount: '100.00',
          currency: 'USD',
          splits: [
            { userId: ME, amount: '50' },
            { userId: ALEX, amount: '50' },
          ],
        },
      ],
    });
    vi.mocked(fetchExchangeRateServer).mockResolvedValue({ error: 'offline' });

    const balances = await getBalances(ME);

    expect(balances.youOwe.toFixed(2)).toBe('0.00');
    expect(balances.unsettledCount).toBe(1);
    expect(balances.unconvertedCurrencies).toEqual(['USD']);
  });

  it('skips groups whose converted plan is unavailable instead of counting native fallback debt', async () => {
    seedGroup({
      id: 'trip',
      name: 'Trip',
      sharedCurrency: 'USD',
      members: [{ userId: ME }, { userId: ALEX }],
      expenses: [
        {
          payerId: ALEX,
          amount: '100.00',
          currency: 'EUR',
          splits: [
            { userId: ME, amount: '50' },
            { userId: ALEX, amount: '50' },
          ],
        },
      ],
    });
    vi.mocked(fetchExchangeRateServer).mockResolvedValue({ error: 'offline' });

    const balances = await getBalances(ME);

    expect(balances.youOwe.toFixed(2)).toBe('0.00');
    expect(balances.unsettledCount).toBe(0);
    expect(balances.unconvertedCurrencies).toEqual(['EUR']);
  });

  it('skips groups with legacy non-shared payments instead of counting fallback debt', async () => {
    seedGroup({
      id: 'trip',
      name: 'Trip',
      sharedCurrency: 'USD',
      members: [{ userId: ME }, { userId: ALEX }],
      expenses: [
        {
          payerId: ALEX,
          amount: '100.00',
          currency: 'USD',
          splits: [
            { userId: ME, amount: '50' },
            { userId: ALEX, amount: '50' },
          ],
        },
      ],
      settlements: [{ fromUserId: ME, toUserId: ALEX, amount: '10.00', currency: 'HKD' }],
    });

    const balances = await getBalances(ME);

    expect(balances.youOwe.toFixed(2)).toBe('0.00');
    expect(balances.unsettledCount).toBe(0);
    expect(balances.unconvertedCurrencies).toEqual([]);
  });

  it('counts group creditor plan rows as owed to the viewer across distinct debtors', async () => {
    seedGroup({
      id: 'dinner',
      name: 'Dinner',
      members: [{ userId: ME }, { userId: ALEX }, { userId: SAM }],
      expenses: [
        {
          payerId: ME,
          amount: '90.00',
          splits: [
            { userId: ME, amount: '30' },
            { userId: ALEX, amount: '40' },
            { userId: SAM, amount: '20' },
          ],
        },
      ],
    });

    const balances = await getBalances(ME);

    expect(balances.youOwe.toFixed(2)).toBe('0.00');
    expect(balances.youAreOwed.toFixed(2)).toBe('60.00');
    expect(balances.unsettledCount).toBe(0);
    expect(balances.owedCount).toBe(2);
  });
});

describe('getActivity', () => {
  it('reports a positive payer self-share as history, not debt', async () => {
    seedExpense({
      id: 'self-share',
      payerId: ME,
      amount: '60.00',
      splits: [{ userId: ME, amount: '60.00' }],
    });

    const [item] = await getActivity(ME, 'all');
    expect(item).toBeDefined();

    expect(item.myShare.toFixed(2)).toBe('0.00');
    expect(item.shareAmount.toFixed(2)).toBe('60.00');
    expect(item.isPayer).toBe(true);
    expect(item.unsettled).toBe(false);
    expect(item.hasSettled).toBe(false);
    expect(item.borrowerId).toBeNull();

    // No settlement control may be derived from the payer's own share.
    expect(activityRowActions(item)).toMatchObject({
      settle: false,
      markUnpaid: false,
      markReceived: false,
      remind: false,
    });
  });

  it('still reports real borrowers and settlement history to the payer', async () => {
    seedExpense({
      id: 'mixed',
      payerId: ME,
      amount: '100.00',
      splits: [
        { userId: ME, amount: '40.00' },
        { userId: ALEX, amount: '40.00' },
        { userId: SAM, amount: '20.00', settledAmount: '20.00' },
      ],
    });

    const item = (await getActivity(ME, 'all')).find((row) => row.id === 'mixed');
    expect(item).toBeDefined();

    expect(item!.myShare.toFixed(2)).toBe('0.00');
    expect(item!.shareAmount.toFixed(2)).toBe('40.00');
    expect(item!.unsettled).toBe(true);
    expect(item!.hasSettled).toBe(true);
    expect(item!.borrowerId).toBe(ALEX);
    expect(item!.participantCount).toBe(3);
  });

  it('keeps a non-payer open share outstanding for the borrower', async () => {
    seedExpense({
      id: 'borrowed',
      payerId: ALEX,
      amount: '90.00',
      splits: [
        { userId: ME, amount: '60.00' },
        { userId: ALEX, amount: '30.00' },
      ],
    });

    const [item] = await getActivity(ME, 'all');
    expect(item.myShare.toFixed(2)).toBe('60.00');
    expect(item.shareAmount.toFixed(2)).toBe('60.00');
    expect(item.isPayer).toBe(false);
    expect(item.unsettled).toBe(true);
    expect(item.groupId).toBeNull();
    expect(item.groupOpen).toBe(false);
    // `borrowerId` is only read for payer rows; the borrow itself stays open.
  });

  it('marks group rows as history with groupOpen driven by the simplified plan', async () => {
    seedGroup({
      id: 'trip',
      name: 'Trip',
      members: [{ userId: ME }, { userId: ALEX }],
      expenses: [
        {
          id: 'group-expense',
          payerId: ALEX,
          amount: '100.00',
          splits: [
            { userId: ME, amount: '50.00' },
            { userId: ALEX, amount: '50.00' },
          ],
        },
      ],
    });

    const [item] = await getActivity(ME, 'all');

    expect(item.groupId).toBe('trip');
    expect(item.groupOpen).toBe(true);
    expect(item.unsettled).toBe(true);
    expect(item.hasSettled).toBe(false);
    expect(item.myShare.toFixed(2)).toBe('50.00');
    expect(item.shareAmount.toFixed(2)).toBe('50.00');
    expect(activityRowActions(item)).toEqual({
      settle: false,
      markUnpaid: false,
      markReceived: false,
      remind: false,
      manage: true,
    });
  });

  it('uses the canonical converted plan to decide groupOpen', async () => {
    seedGroup({
      id: 'trip',
      name: 'Trip',
      members: [{ userId: ME }, { userId: ALEX }],
      expenses: [
        {
          id: 'group-expense',
          payerId: ALEX,
          amount: '100.00',
          currency: 'USD',
          rate: '7.8',
          rateToCurrency: 'HKD',
          splits: [
            { userId: ME, amount: '50.00' },
            { userId: ALEX, amount: '50.00' },
          ],
        },
      ],
      settlements: [{ fromUserId: ME, toUserId: ALEX, amount: '390.00', currency: 'HKD' }],
    });

    const [item] = await getActivity(ME, 'all');

    expect(item.groupOpen).toBe(false);
    expect(item.unsettled).toBe(false);
  });

  it('closes a group row once the group plan is square', async () => {
    seedGroup({
      id: 'trip',
      name: 'Trip',
      members: [{ userId: ME }, { userId: ALEX }],
      expenses: [
        {
          id: 'group-expense',
          payerId: ALEX,
          amount: '100.00',
          splits: [
            { userId: ME, amount: '50.00' },
            { userId: ALEX, amount: '50.00' },
          ],
        },
      ],
      settlements: [{ fromUserId: ME, toUserId: ALEX, amount: '50.00' }],
    });

    const [item] = await getActivity(ME, 'all');

    expect(item.groupOpen).toBe(false);
    expect(item.unsettled).toBe(false);
    expect(item.hasSettled).toBe(false);
    expect(activityRowActions(item)).toMatchObject({
      settle: false,
      markUnpaid: false,
      markReceived: false,
      manage: true,
    });
  });
});

describe('getGroup', () => {
  it('returns the simplified plan, payments and open transfer count', async () => {
    seedGroup({
      id: 'trip',
      name: 'Trip',
      members: [{ userId: ME }, { userId: ALEX }, { userId: SAM }],
      expenses: [
        {
          payerId: SAM,
          amount: '100.00',
          splits: [
            { userId: ME, amount: '25.00' },
            { userId: ALEX, amount: '25.00' },
            { userId: SAM, amount: '50.00' },
          ],
        },
      ],
      settlements: [{ fromUserId: ME, toUserId: SAM, amount: '10.00', note: 'deposit' }],
    });

    const group = await getGroup('trip', ME);

    expect(group).not.toBeNull();
    expect(group!.plan.map((row) => [row.debtorId, row.creditorId, row.amountCents])).toEqual([
      [ALEX, SAM, 25_00],
      [ME, SAM, 15_00],
    ]);
    expect(group!.openTransferCount).toBe(2);
    expect(group!.unsettledCount).toBe(2);
    expect(group!.expenseCount).toBe(1);
    expect(group!.balances.total.toFixed(2)).toBe('100.00');
    expect(group!.balances.memberNets.get(ME)?.toFixed(2)).toBe('-15.00');
    expect(group!.payments).toEqual([
      expect.objectContaining({ fromUserId: ME, toUserId: SAM, note: 'deposit' }),
    ]);
    expect(group!.sharedCurrency).toBe('HKD');
    expect(group!.viewerCurrency).toBe('HKD');
    expect(group!.sharedPlanLinks).toEqual([]);
    expect(group!.balances.unconvertedCurrencies).toEqual([]);
    expect(group!.convertedPlan).toEqual(group!.plan);
    expect(group!.nativePlan.map((row) => [row.debtorId, row.creditorId, row.amountCents])).toEqual(
      [
        [ALEX, SAM, 25_00],
        [ME, SAM, 25_00],
      ],
    );
    expect(group!.convertedPlanMissingCurrencies).toEqual([]);
    expect(group!.convertedPlanNonSharedPaymentCurrencies).toEqual([]);
    expect(group!.convertedPlanUnavailableReason).toBeNull();
    expect(group!.balancesUnavailableReason).toBeNull();
    expect(group!.balances.unavailableReason).toBeNull();
    expect(group!.canonicalPlanIsIdentity).toBe(true);
    expect(group!.hasViewToggle).toBe(false);
  });

  it('computes balances in the group shared currency and only lists the viewer active links', async () => {
    seedGroup({
      id: 'trip',
      name: 'Trip',
      sharedCurrency: 'USD',
      members: [{ userId: ME }, { userId: ALEX }],
      expenses: [
        {
          payerId: ALEX,
          amount: '100.00',
          currency: 'USD',
          splits: [
            { userId: ME, amount: '50.00' },
            { userId: ALEX, amount: '50.00' },
          ],
        },
        {
          payerId: ME,
          amount: '100.00',
          currency: 'HKD',
          rate: '0.13',
          rateToCurrency: 'USD',
          createdAt: new Date('2026-11-02T00:00:00Z'),
          splits: [
            { userId: ME, amount: '50.00' },
            { userId: ALEX, amount: '50.00' },
          ],
        },
      ],
    });
    const future = new Date(Date.now() + 60 * 60 * 1000);
    const past = new Date(Date.now() - 60 * 60 * 1000);
    const shareSnapshot = {
      version: 1 as const,
      groupName: 'Trip',
      sharedCurrency: 'USD',
      sharedAt: new Date().toISOString(),
      expiresAt: future.toISOString(),
      members: [{ name: 'Me' }],
      expenses: [],
      plan: [],
      rates: { USD: { rate: '1', toCurrency: 'USD' } },
      receiverTotals: [],
      receiverConvertedTotals: [],
    };
    const share = (overrides: Record<string, unknown>) => ({
      id: 'share',
      token: 'token',
      groupId: 'trip',
      createdById: ME,
      revokedAt: null,
      createdAt: new Date(),
      expiresAt: future,
      snapshot: shareSnapshot,
      ...overrides,
    });
    fake.state.planShares.push(
      share({ id: 'active', token: 'active-token' }),
      share({ id: 'revoked', token: 'revoked-token', revokedAt: new Date() }),
      share({ id: 'expired', token: 'expired-token', expiresAt: past }),
      share({ id: 'other-user', token: 'other-token', createdById: ALEX }),
      share({ id: 'other-group', token: 'other-group-token', groupId: 'elsewhere' }),
    );

    const group = await getGroup('trip', ME);

    expect(group).not.toBeNull();
    expect(group!.sharedCurrency).toBe('USD');
    expect(group!.viewerCurrency).toBe('USD');
    expect(group!.rates).toEqual({
      HKD: { rate: '0.13', toCurrency: 'USD' },
      USD: { rate: '1', toCurrency: 'USD' },
    });
    expect(group!.sharedCurrencyRates).toEqual(group!.rates);
    expect(group!.balances.total.toFixed(2)).toBe('113.00');
    expect(group!.balances.memberNets.get(ME)?.toFixed(2)).toBe('-43.50');
    expect(group!.balances.memberNets.get(ALEX)?.toFixed(2)).toBe('43.50');
    expect(group!.balances.viewerOwes.toFixed(2)).toBe('43.50');
    expect(group!.balances.owedToViewer.toFixed(2)).toBe('0.00');
    expect(group!.sharedPlanLinks.map((link) => link.token)).toEqual(['active-token']);
    expect(group!.sharedPlanLinks[0].snapshot).toEqual(shareSnapshot);
    expect(group!.convertedPlan).toEqual([
      {
        debtorId: ME,
        debtorName: 'Me',
        creditorId: ALEX,
        creditorName: 'Alex',
        currency: 'USD',
        amountCents: 43_50,
      },
    ]);
    expect(group!.nativePlan).toEqual([
      {
        debtorId: ALEX,
        debtorName: 'Alex',
        creditorId: ME,
        creditorName: 'Me',
        currency: 'HKD',
        amountCents: 50_00,
      },
      {
        debtorId: ME,
        debtorName: 'Me',
        creditorId: ALEX,
        creditorName: 'Alex',
        currency: 'USD',
        amountCents: 50_00,
      },
    ]);
    expect(group!.plan).toEqual(group!.convertedPlan);
    expect(group!.openTransferCount).toBe(1);
    expect(group!.canonicalPlanIsIdentity).toBe(false);
    expect(group!.hasViewToggle).toBe(true);
    expect(group!.convertedPlanUnavailableReason).toBeNull();
  });

  it('marks the converted plan unavailable when a rate is missing, keeping the native plan', async () => {
    seedGroup({
      id: 'trip',
      name: 'Trip',
      sharedCurrency: 'USD',
      members: [{ userId: ME }, { userId: ALEX }],
      expenses: [
        {
          payerId: ALEX,
          amount: '100.00',
          currency: 'HKD',
          splits: [
            { userId: ME, amount: '50.00' },
            { userId: ALEX, amount: '50.00' },
          ],
        },
      ],
    });
    vi.mocked(fetchExchangeRateServer).mockResolvedValue({ error: 'offline' });

    const group = await getGroup('trip', ME);

    expect(group).not.toBeNull();
    expect(group!.convertedPlan).toBeNull();
    expect(group!.plan).toEqual([]);
    expect(group!.nativePlan).toEqual([
      {
        debtorId: ME,
        debtorName: 'Me',
        creditorId: ALEX,
        creditorName: 'Alex',
        currency: 'HKD',
        amountCents: 50_00,
      },
    ]);
    expect(group!.convertedPlanMissingCurrencies).toEqual(['HKD']);
    expect(group!.convertedPlanUnavailableReason).toBe('missing-rates');
    expect(group!.balancesUnavailableReason).toBe('missing-rates');
    expect(group!.balances.unavailableReason).toBe('missing-rates');
    expect(group!.balances.memberNets.size).toBe(0);
    expect(group!.balances.owedToViewer.toFixed(2)).toBe('0.00');
    expect(group!.balances.viewerOwes.toFixed(2)).toBe('0.00');
    expect(group!.openTransferCount).toBe(1);
    expect(group!.hasViewToggle).toBe(true);
  });

  it('marks the converted plan unavailable when a legacy group payment uses another currency', async () => {
    seedGroup({
      id: 'trip',
      name: 'Trip',
      sharedCurrency: 'USD',
      members: [{ userId: ME }, { userId: ALEX }],
      expenses: [
        {
          payerId: ALEX,
          amount: '100.00',
          currency: 'USD',
          splits: [
            { userId: ME, amount: '50.00' },
            { userId: ALEX, amount: '50.00' },
          ],
        },
      ],
      settlements: [{ fromUserId: ME, toUserId: ALEX, amount: '10.00', currency: 'HKD' }],
    });

    const group = await getGroup('trip', ME);

    expect(group).not.toBeNull();
    expect(group!.convertedPlan).toBeNull();
    expect(group!.convertedPlanUnavailableReason).toBe('non-shared-payments');
    expect(group!.convertedPlanNonSharedPaymentCurrencies).toEqual(['HKD']);
    expect(group!.balancesUnavailableReason).toBe('non-shared-payments');
    expect(group!.balances.unavailableReason).toBe('non-shared-payments');
    expect(group!.balances.memberNets.size).toBe(0);
    expect(group!.balances.viewerOwes.toFixed(2)).toBe('0.00');
    // Native plan includes the legacy HKD payment as well as the USD expense row.
    expect(group!.nativePlan).toHaveLength(2);
  });

  it('exposes each member cost share, including shares paid by others and zero members', async () => {
    seedGroup({
      id: 'trip',
      name: 'Trip',
      sharedCurrency: 'HKD',
      members: [{ userId: ME }, { userId: ALEX }, { userId: SAM }, { userId: LEE }],
      expenses: [
        {
          payerId: ALEX,
          amount: '100.00',
          splits: [
            { userId: ME, amount: '25.00' },
            { userId: ALEX, amount: '25.00' },
            { userId: SAM, amount: '50.00' },
          ],
        },
        {
          payerId: ME,
          amount: '100.00',
          currency: 'USD',
          rate: '7.8',
          rateToCurrency: 'HKD',
          splits: [
            { userId: ME, amount: '50.00' },
            { userId: ALEX, amount: '50.00' },
          ],
        },
        {
          payerId: SAM,
          amount: '60.00',
          deletedAt: new Date('2026-11-03T00:00:00Z'),
          splits: [{ userId: ME, amount: '60.00' }],
        },
      ],
      settlements: [{ fromUserId: ME, toUserId: ALEX, amount: '10.00' }],
    });

    const group = await getGroup('trip', ME);

    expect(group).not.toBeNull();
    expect(group!.memberCostShares.get(ME)).toEqual({
      memberId: ME,
      sharedCents: 25_00 + 390_00,
      nativeCents: new Map([
        ['HKD', 25_00],
        ['USD', 50_00],
      ]),
      unconvertedCurrencies: [],
    });
    expect(group!.memberCostShares.get(ALEX)).toEqual({
      memberId: ALEX,
      sharedCents: 25_00 + 390_00,
      nativeCents: new Map([
        ['HKD', 25_00],
        ['USD', 50_00],
      ]),
      unconvertedCurrencies: [],
    });
    expect(group!.memberCostShares.get(SAM)).toEqual({
      memberId: SAM,
      sharedCents: 50_00,
      nativeCents: new Map([['HKD', 50_00]]),
      unconvertedCurrencies: [],
    });
    expect(group!.memberCostShares.get(LEE)).toEqual({
      memberId: LEE,
      sharedCents: 0,
      nativeCents: new Map(),
      unconvertedCurrencies: [],
    });
  });
});

describe('listGroups', () => {
  it('derives open transfer counts from group ledgers', async () => {
    seedGroup({
      id: 'open',
      name: 'Open group',
      members: [{ userId: ME }, { userId: ALEX }],
      expenses: [
        {
          payerId: ALEX,
          amount: '40.00',
          splits: [
            { userId: ME, amount: '20.00' },
            { userId: ALEX, amount: '20.00' },
          ],
        },
      ],
    });
    seedGroup({
      id: 'square',
      name: 'Square group',
      members: [{ userId: ME }, { userId: ALEX }],
      expenses: [
        {
          payerId: ALEX,
          amount: '40.00',
          splits: [
            { userId: ME, amount: '20.00' },
            { userId: ALEX, amount: '20.00' },
          ],
        },
      ],
      settlements: [{ fromUserId: ME, toUserId: ALEX, amount: '20.00' }],
    });
    seedGroup({
      id: 'other',
      name: 'Other group',
      members: [{ userId: ALEX }, { userId: SAM }],
    });

    const groups = await listGroups(ME);
    const byId = Object.fromEntries(
      groups.map((group) => [group.id, [group.openTransferCount, group.unsettledCount]]),
    );

    expect(byId).toEqual({ open: [1, 1], square: [0, 0] });
  });
});
