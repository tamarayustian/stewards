import { beforeEach, describe, expect, it, vi } from 'vitest';

import { Prisma } from '@/lib/generated/prisma/client';
import { activityRowActions } from './activity-actions';
import { getActivity, getBalances } from './expenses';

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
  type Query = { model: 'expense' | 'expenseSplit'; where: Row };

  const state = {
    users: [] as Row[],
    expenses: [] as Row[],
    splits: [] as Row[],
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
    },
  };

  return { state, db };
});

vi.mock('@/lib/db', () => ({ default: fake.db }));

const dec = (value: string) => new Prisma.Decimal(value);

const ME = 'u-me';
const ALEX = 'u-alex';
const SAM = 'u-sam';
const NAMES: Record<string, string> = { [ME]: 'Me', [ALEX]: 'Alex', [SAM]: 'Sam' };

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

beforeEach(() => {
  fake.state.users.length = 0;
  fake.state.expenses.length = 0;
  fake.state.splits.length = 0;
  fake.state.queries.length = 0;
  seedUser(ME);
  seedUser(ALEX);
  seedUser(SAM);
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

  it('keeps both query directions scoped to the opposite payer', async () => {
    await getBalances(ME);

    const splitQueries = fake.state.queries
      .filter((query) => query.model === 'expenseSplit')
      .map((query) => query.where);

    expect(splitQueries).toEqual([
      expect.objectContaining({
        userId: ME,
        expense: expect.objectContaining({ paidById: { not: ME } }),
      }),
      expect.objectContaining({
        userId: { not: ME },
        expense: expect.objectContaining({ paidById: ME }),
      }),
    ]);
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
    // `borrowerId` is only read for payer rows; the borrow itself stays open.
  });
});
