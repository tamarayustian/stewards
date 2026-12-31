import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { GroupPlanShareSnapshot } from './group-plan-share';

const fake = vi.hoisted(() => {
  type Row = Record<string, unknown>;
  const state = { rows: [] as Row[], lastWhere: null as Row | null, lastOrderBy: null as unknown };

  const matches = (row: Row, where: Row): boolean =>
    Object.entries(where).every(([key, condition]) => {
      if (condition !== null && typeof condition === 'object' && !(condition instanceof Date)) {
        if ('gt' in condition) {
          const value = row[key] as Date;
          return value.getTime() > (condition.gt as Date).getTime();
        }
        return false;
      }
      return row[key] === condition;
    });

  const db = {
    groupPlanShare: {
      findUnique: async ({ where }: { where: Row }) =>
        state.rows.find((row) => row.token === where.token) ?? null,
      findMany: async ({ where, orderBy }: { where: Row; orderBy?: unknown }) => {
        state.lastWhere = where;
        state.lastOrderBy = orderBy ?? null;
        return state.rows
          .filter((row) => matches(row, where))
          .sort((a, b) => (b.createdAt as Date).getTime() - (a.createdAt as Date).getTime());
      },
    },
  };

  return { state, db };
});

vi.mock('@/lib/db', () => ({ default: fake.db }));

import {
  createShareToken,
  listActiveGroupPlanShares,
  loadPublicGroupPlanShare,
  parseGroupPlanShareSnapshot,
} from './group-plan-share-queries';

const NOW = new Date('2026-12-31T12:00:00.000Z');
const future = new Date(NOW.getTime() + 60 * 60 * 1000);
const past = new Date(NOW.getTime() - 60 * 60 * 1000);

const snapshot: GroupPlanShareSnapshot = {
  version: 1,
  groupName: 'Trip',
  sharedCurrency: 'HKD',
  sharedAt: past.toISOString(),
  expiresAt: future.toISOString(),
  members: [{ name: 'Alex' }],
  expenses: [
    {
      note: 'Dinner',
      occurredAt: past.toISOString(),
      currency: 'HKD',
      amountCents: 10000,
      paidByName: 'Alex',
      splits: [{ name: 'Alex', amountCents: 5000 }],
    },
  ],
  plan: [
    {
      debtorName: 'Bea',
      creditorName: 'Alex',
      currency: 'HKD',
      amountCents: 5000,
      convertedCents: 5000,
    },
  ],
  rates: { HKD: { rate: '1', toCurrency: 'HKD' } },
  receiverTotals: [{ name: 'Alex', currency: 'HKD', amountCents: 5000 }],
  receiverConvertedTotals: [{ name: 'Alex', convertedCents: 5000 }],
};

function row(overrides: Record<string, unknown> = {}) {
  return {
    token: 'token-1',
    snapshot,
    revokedAt: null as Date | null,
    expiresAt: future,
    group: { deletedAt: null as Date | null },
    ...overrides,
  };
}

beforeEach(() => {
  fake.state.rows.length = 0;
  fake.state.lastWhere = null;
  fake.state.lastOrderBy = null;
});

describe('parseGroupPlanShareSnapshot', () => {
  it('accepts a valid v1 snapshot and rejects malformed shapes', () => {
    expect(parseGroupPlanShareSnapshot(snapshot)).toEqual(snapshot);
    expect(parseGroupPlanShareSnapshot({ ...snapshot, version: 2 })).toBeNull();
    expect(parseGroupPlanShareSnapshot({ ...snapshot, version: 99 })).toBeNull();
    expect(parseGroupPlanShareSnapshot({ ...snapshot, plan: 'nope' })).toBeNull();
    expect(
      parseGroupPlanShareSnapshot({
        ...snapshot,
        plan: [{ ...snapshot.plan[0], amountCents: '5000' }],
      }),
    ).toBeNull();
    expect(parseGroupPlanShareSnapshot({ ...snapshot, rates: { HKD: { rate: 1 } } })).toBeNull();
    expect(parseGroupPlanShareSnapshot(null)).toBeNull();
  });

  it('accepts a v2 snapshot with a valid planView and rejects an invalid one', () => {
    const v2 = { ...snapshot, version: 2, planView: 'converted' };
    expect(parseGroupPlanShareSnapshot(v2)).toEqual(v2);
    expect(
      parseGroupPlanShareSnapshot({ ...snapshot, version: 2, planView: 'native' }),
    ).toMatchObject({ version: 2, planView: 'native' });
    expect(parseGroupPlanShareSnapshot({ ...snapshot, version: 2, planView: 'other' })).toBeNull();
  });
});

describe('loadPublicGroupPlanShare', () => {
  it('returns the stored snapshot for an active token', async () => {
    fake.state.rows.push(row());

    await expect(loadPublicGroupPlanShare('token-1', NOW)).resolves.toEqual(snapshot);
  });

  it('returns null for missing, revoked, expired or deleted-group rows', async () => {
    fake.state.rows.push(
      row({ token: 'revoked', revokedAt: past }),
      row({ token: 'expired', expiresAt: past }),
      row({ token: 'deleted', group: { deletedAt: past } }),
    );

    await expect(loadPublicGroupPlanShare('missing', NOW)).resolves.toBeNull();
    await expect(loadPublicGroupPlanShare('revoked', NOW)).resolves.toBeNull();
    await expect(loadPublicGroupPlanShare('expired', NOW)).resolves.toBeNull();
    await expect(loadPublicGroupPlanShare('deleted', NOW)).resolves.toBeNull();
  });

  it('treats the exact expiry instant as expired', async () => {
    fake.state.rows.push(row({ expiresAt: NOW }));

    await expect(loadPublicGroupPlanShare('token-1', NOW)).resolves.toBeNull();
  });

  it('returns null for a tampered snapshot shape', async () => {
    fake.state.rows.push(row({ snapshot: { ...snapshot, version: 99 } }));

    await expect(loadPublicGroupPlanShare('token-1', NOW)).resolves.toBeNull();
  });
});

describe('listActiveGroupPlanShares', () => {
  it('returns only the viewer active shares sorted newest first', async () => {
    const older = new Date(NOW.getTime() - 2 * 60 * 60 * 1000);
    const newer = new Date(NOW.getTime() - 60 * 60 * 1000);
    fake.state.rows.push(
      {
        id: 'older',
        token: 't-old',
        groupId: 'g1',
        createdById: 'u1',
        revokedAt: null,
        expiresAt: future,
        createdAt: older,
        snapshot,
      },
      {
        id: 'newer',
        token: 't-new',
        groupId: 'g1',
        createdById: 'u1',
        revokedAt: null,
        expiresAt: future,
        createdAt: newer,
        snapshot,
      },
      {
        id: 'revoked',
        token: 't-rev',
        groupId: 'g1',
        createdById: 'u1',
        revokedAt: past,
        expiresAt: future,
        createdAt: newer,
        snapshot,
      },
      {
        id: 'expired',
        token: 't-exp',
        groupId: 'g1',
        createdById: 'u1',
        revokedAt: null,
        expiresAt: NOW,
        createdAt: newer,
        snapshot,
      },
      {
        id: 'other-user',
        token: 't-other',
        groupId: 'g1',
        createdById: 'u2',
        revokedAt: null,
        expiresAt: future,
        createdAt: newer,
        snapshot,
      },
      {
        id: 'other-group',
        token: 't-group',
        groupId: 'g2',
        createdById: 'u1',
        revokedAt: null,
        expiresAt: future,
        createdAt: newer,
        snapshot,
      },
      {
        id: 'invalid-snapshot',
        token: 't-bad',
        groupId: 'g1',
        createdById: 'u1',
        revokedAt: null,
        expiresAt: future,
        createdAt: newer,
        snapshot: { ...snapshot, version: 99 },
      },
    );

    const links = await listActiveGroupPlanShares('g1', 'u1', NOW);

    expect(links.map((link) => link.id)).toEqual(['newer', 'older']);
    expect(links[0]).toMatchObject({
      id: 'newer',
      token: 't-new',
      createdAt: newer,
      expiresAt: future,
      snapshot,
    });
    expect(fake.state.lastWhere).toEqual({
      groupId: 'g1',
      createdById: 'u1',
      revokedAt: null,
      expiresAt: { gt: NOW },
    });
    expect(fake.state.lastOrderBy).toEqual({ createdAt: 'desc' });
  });
});

describe('createShareToken', () => {
  it('creates a 32-byte URL-safe token', () => {
    const token = createShareToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(createShareToken()).not.toBe(token);
  });
});
