import { Prisma } from '@/lib/generated/prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { loadGroupLedgerData, loadGroupLedgersForUser } from './group-ledger-queries';

const fake = vi.hoisted(() => {
  type Row = Record<string, unknown>;

  const state = {
    groups: [] as Row[],
    users: [] as Row[],
    userQueries: 0,
  };

  const matches = (row: Row, where: Row): boolean =>
    Object.entries(where).every(([key, condition]) => {
      if (condition !== null && typeof condition === 'object') {
        if ('in' in condition) {
          return (condition.in as unknown[]).includes(row[key]);
        }
        return false;
      }
      return row[key] === condition;
    });

  const db = {
    group: {
      findMany: async ({ where }: { where: Row }) =>
        state.groups.filter((group) => {
          if (group.deletedAt !== where.deletedAt) return false;
          const memberFilter = (where.members as Row | undefined)?.some as Row | undefined;
          if (!memberFilter) return true;
          return (group.members as Row[]).some((member) => matches(member, memberFilter));
        }),
      findFirst: async ({ where }: { where: Row }) =>
        state.groups.find((group) => matches(group, where)) ?? null,
    },
    user: {
      findMany: async ({ where }: { where: Row }) => {
        state.userQueries += 1;
        return state.users.filter((user) => matches(user, where));
      },
    },
  };

  return { state, db };
});

vi.mock('@/lib/db', () => ({ default: fake.db }));

const dec = (value: string) => new Prisma.Decimal(value);
const date = new Date('2026-11-01T00:00:00Z');

function seedGroup(id: string, name: string, deletedAt: Date | null = null) {
  fake.state.groups.push({
    id,
    name,
    sharedCurrency: 'HKD',
    archivedAt: null,
    deletedAt,
    members: [{ userId: 'u1', user: { name: 'Alice' } }],
    expenses: [
      {
        amount: dec('100'),
        currency: 'HKD',
        rate: null,
        rateToCurrency: null,
        paidById: 'u1',
        note: 'Dinner',
        occurredAt: date,
        createdAt: date,
        splits: [
          { userId: 'u1', amount: dec('40') },
          { userId: 'u2', amount: dec('60') },
        ],
      },
    ],
    settlements: [
      {
        id: `${id}-payment`,
        fromUserId: 'u2',
        toUserId: 'u1',
        amount: dec('10'),
        currency: 'HKD',
        occurredAt: date,
        note: 'partial',
      },
    ],
  });
}

beforeEach(() => {
  fake.state.groups.length = 0;
  fake.state.users.length = 0;
  fake.state.userQueries = 0;
  fake.state.users.push({ id: 'u1', name: 'Alice' }, { id: 'u2', name: 'Bob' });
});

describe('loadGroupLedgersForUser', () => {
  it('builds each group ledger and resolves missing names in one batch', async () => {
    seedGroup('g1', 'Trip');
    seedGroup('g2', 'Dinner');

    const ledgers = await loadGroupLedgersForUser('u1');

    expect(ledgers.map((ledger) => ledger.id)).toEqual(['g1', 'g2']);
    expect(fake.state.userQueries).toBe(1);

    const trip = ledgers[0];
    expect(trip.name).toBe('Trip');
    expect(trip.sharedCurrency).toBe('HKD');
    expect(trip.names.get('u2')).toBe('Bob');
    expect(trip.ledger.plan).toEqual([
      {
        debtorId: 'u2',
        debtorName: 'Bob',
        creditorId: 'u1',
        creditorName: 'Alice',
        currency: 'HKD',
        amountCents: 50_00,
      },
    ]);
    expect(trip.memberIds).toEqual(['u1']);
    expect(trip.expenses).toEqual([
      { amount: dec('100'), currency: 'HKD', rate: null, rateToCurrency: null, createdAt: date },
    ]);
    expect(trip.snapshotExpenses).toEqual([
      {
        note: 'Dinner',
        occurredAt: date,
        createdAt: date,
        currency: 'HKD',
        amount: dec('100'),
        paidById: 'u1',
        splits: [
          { userId: 'u1', amount: dec('40') },
          { userId: 'u2', amount: dec('60') },
        ],
      },
    ]);
    expect(trip.payments).toEqual([
      {
        id: 'g1-payment',
        fromUserId: 'u2',
        toUserId: 'u1',
        amount: dec('10'),
        currency: 'HKD',
        occurredAt: date,
        note: 'partial',
      },
    ]);
  });

  it('skips resolving names when every referenced user is a member', async () => {
    fake.state.groups.push({
      id: 'g1',
      name: 'Trip',
      sharedCurrency: 'USD',
      archivedAt: null,
      deletedAt: null,
      members: [
        { userId: 'u1', user: { name: 'Alice' } },
        { userId: 'u2', user: { name: 'Bob' } },
      ],
      expenses: [],
      settlements: [],
    });

    const [ledger] = await loadGroupLedgersForUser('u1');

    expect(ledger.sharedCurrency).toBe('USD');
    expect(ledger.ledger.plan).toEqual([]);
    expect(fake.state.userQueries).toBe(0);
  });
});

describe('loadGroupLedgerData', () => {
  it('loads one active group on the given client', async () => {
    seedGroup('g1', 'Trip');

    const ledger = await loadGroupLedgerData(fake.db as unknown as Prisma.TransactionClient, 'g1');

    expect(ledger?.id).toBe('g1');
    expect(ledger?.ledger.positions.get('HKD')).toEqual(
      new Map([
        ['u1', 50_00],
        ['u2', -50_00],
      ]),
    );
  });

  it('returns null for a missing or deleted group', async () => {
    seedGroup('gone', 'Gone', new Date('2026-11-02T00:00:00Z'));

    expect(
      await loadGroupLedgerData(fake.db as unknown as Prisma.TransactionClient, 'gone'),
    ).toBeNull();
    expect(
      await loadGroupLedgerData(fake.db as unknown as Prisma.TransactionClient, 'missing'),
    ).toBeNull();
  });
});
