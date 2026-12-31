import { beforeEach, describe, expect, it, vi } from 'vitest';

import { Prisma } from '@/lib/generated/prisma/client';
import { fetchExchangeRateServer } from '@/lib/rates-server';
import type { PersonLedgerCreditRow } from './person-ledger';
import { getCreditOnlyPairs, getPairBalances, getPairDetail, loadPairCredits } from './balances';
import { summarizePairCredits } from './outstanding';

vi.mock('@/lib/rates-server', () => ({ fetchExchangeRateServer: vi.fn() }));

/**
 * A stand-in for `@/lib/db`.
 *
 * The repo has no test database, so the pair queries cannot be exercised
 * against Postgres. Instead this fake keeps rows in memory and answers each
 * query by *evaluating the where clause the production code passes in* —
 * equality, `null`, nested relation equality (e.g. `expense.paidById`) and
 * `OR` branches. That makes the test score the real query shape rather than a
 * prepared answer: drop a direction, a `deletedAt` filter or `otherUserId`
 * scoping and the rows leaking through show up as failures.
 *
 * The fake ignores `select` and `include`; every fixture row carries the union
 * of the columns under test.
 */
const fake = vi.hoisted(() => {
  type Row = Record<string, unknown>;

  const state = {
    users: [] as Row[],
    splits: [] as Row[],
    settlements: [] as Row[],
    groups: [] as Row[],
  };

  function matches(row: Row, where: Row): boolean {
    return Object.entries(where).every(([key, condition]) => {
      if (key === 'OR') {
        return (condition as Row[]).some((branch) => matches(row, branch));
      }
      if (condition !== null && typeof condition === 'object') {
        if ('in' in condition) {
          return (condition.in as unknown[]).includes(row[key]);
        }
        if ('not' in condition) {
          return row[key] !== condition.not;
        }
        const related = row[key];
        return typeof related === 'object' && related !== null
          ? matches(related as Row, condition as Row)
          : false;
      }
      return row[key] === condition;
    });
  }

  const db = {
    user: {
      findUnique: async ({ where }: { where: Row }) =>
        state.users.find((user) => matches(user, where)) ?? null,
      findFirst: async ({ where }: { where: Row }) =>
        state.users.find((user) => matches(user, where)) ?? null,
      findMany: async ({ where }: { where: Row }) =>
        state.users.filter((user) => matches(user, where)),
    },
    expenseSplit: {
      findMany: async ({ where }: { where: Row }) =>
        state.splits.filter((split) => matches(split, where)),
    },
    settlement: {
      findMany: async ({ where }: { where: Row }) =>
        state.settlements.filter((settlement) => matches(settlement, where)),
    },
    group: {
      findMany: async ({
        where,
      }: {
        where: { deletedAt?: null; members?: { some?: { userId?: string } } };
      }) =>
        state.groups.filter(
          (group) =>
            (where.deletedAt === undefined || group.deletedAt === where.deletedAt) &&
            (!where.members?.some?.userId ||
              (group.members as Row[]).some(
                (member) => member.userId === where.members?.some?.userId,
              )),
        ),
    },
  };

  return { state, db };
});

vi.mock('@/lib/db', () => ({ default: fake.db }));

const dec = (value: string) => new Prisma.Decimal(value);

const VIEWER = 'u-viewer';
const ALEX = 'u-alex';
const SAM = 'u-sam';

function seedUser(id: string, name: string, currency = 'HKD') {
  fake.state.users.push({ id, name, currency, phone: null, isRegistered: true, deletedAt: null });
}

function seedSplit(input: {
  id: string;
  debtorId: string;
  payerId: string;
  amount: string;
  settledAmount?: string;
  currency?: string;
  rate?: string | null;
  rateToCurrency?: string | null;
  date?: Date;
  note?: string;
}) {
  const currency = input.currency ?? 'HKD';
  const date = input.date ?? new Date('2026-11-01T00:00:00Z');
  fake.state.splits.push({
    id: input.id,
    userId: input.debtorId,
    amount: dec(input.amount),
    settledAmount: dec(input.settledAmount ?? '0'),
    settledAt: null,
    user: { name: input.debtorId, phone: null, isRegistered: true },
    expense: {
      id: `expense-${input.id}`,
      createdAt: date,
      occurredAt: date,
      note: input.note ?? `Note ${input.id}`,
      amount: dec(input.amount),
      currency,
      rate: input.rate ?? null,
      rateToCurrency: input.rateToCurrency ?? null,
      paidById: input.payerId,
      deletedAt: null,
      groupId: null,
    },
  });
}

function seedSettlement(input: {
  fromUserId: string;
  toUserId: string;
  amount: string;
  allocated?: string;
  currency?: string;
  occurredAt?: Date;
  deletedAt?: Date | null;
  groupId?: string | null;
}) {
  fake.state.settlements.push({
    fromUserId: input.fromUserId,
    toUserId: input.toUserId,
    amount: dec(input.amount),
    currency: input.currency ?? 'HKD',
    occurredAt: input.occurredAt ?? new Date('2026-11-05T00:00:00Z'),
    allocations: input.allocated ? [{ amount: dec(input.allocated) }] : [],
    deletedAt: input.deletedAt ?? null,
    groupId: input.groupId ?? null,
  });
}

function seedGroup(input: {
  id: string;
  name: string;
  sharedCurrency?: string;
  memberIds: string[];
  expenses?: {
    amount: string;
    paidById: string;
    currency?: string;
    rate?: string | null;
    rateToCurrency?: string | null;
    createdAt?: Date;
    splits: { userId: string; amount: string }[];
  }[];
  payments?: {
    id: string;
    fromUserId: string;
    toUserId: string;
    amount: string;
    currency?: string;
  }[];
}) {
  const memberNames = new Map(fake.state.users.map((user) => [user.id, user.name]));
  fake.state.groups.push({
    id: input.id,
    name: input.name,
    sharedCurrency: input.sharedCurrency ?? 'HKD',
    archivedAt: null,
    deletedAt: null,
    members: input.memberIds.map((userId) => ({
      userId,
      user: { name: memberNames.get(userId) ?? userId },
    })),
    expenses: (input.expenses ?? []).map((expense) => ({
      amount: dec(expense.amount),
      currency: expense.currency ?? 'HKD',
      rate: expense.rate ?? null,
      rateToCurrency: expense.rateToCurrency ?? null,
      paidById: expense.paidById,
      createdAt: expense.createdAt ?? new Date('2026-11-10T00:00:00Z'),
      deletedAt: null,
      splits: expense.splits.map((split) => ({
        userId: split.userId,
        amount: dec(split.amount),
      })),
    })),
    settlements: (input.payments ?? []).map((payment) => ({
      id: payment.id,
      fromUserId: payment.fromUserId,
      toUserId: payment.toUserId,
      amount: dec(payment.amount),
      currency: payment.currency ?? 'HKD',
      occurredAt: new Date('2026-11-11T00:00:00Z'),
      note: null,
      deletedAt: null,
    })),
  });
}

const creditRows = (detail: NonNullable<Awaited<ReturnType<typeof getPairDetail>>>) =>
  detail.ledger.openRows.filter((row): row is PersonLedgerCreditRow => row.kind === 'credit');

beforeEach(() => {
  fake.state.users.length = 0;
  fake.state.splits.length = 0;
  fake.state.settlements.length = 0;
  fake.state.groups.length = 0;
  vi.mocked(fetchExchangeRateServer).mockReset();
  seedUser(VIEWER, 'Viewer', 'HKD');
  seedUser(ALEX, 'Alex', 'HKD');
  seedUser(SAM, 'Sam', 'USD');
});

describe('loadPairCredits', () => {
  beforeEach(() => {
    seedSettlement({ fromUserId: VIEWER, toUserId: ALEX, amount: '25.00' });
    seedSettlement({ fromUserId: ALEX, toUserId: VIEWER, amount: '10.00' });
    seedSettlement({ fromUserId: VIEWER, toUserId: SAM, amount: '50.00', currency: 'USD' });
    // Neither side is the viewer: must never appear in the viewer's read.
    seedSettlement({ fromUserId: ALEX, toUserId: SAM, amount: '99.00' });
    // Soft-deleted: excluded even though it is between the two of them.
    seedSettlement({
      fromUserId: VIEWER,
      toUserId: ALEX,
      amount: '5.00',
      deletedAt: new Date('2026-11-06T00:00:00Z'),
    });
  });

  it('reads both directions of every settlement the viewer is party to', async () => {
    const settlements = await loadPairCredits(VIEWER);
    expect(settlements).toHaveLength(3);
    expect(
      settlements.map((settlement) => `${settlement.fromUserId}:${settlement.toUserId}`).sort(),
    ).toEqual([`${ALEX}:${VIEWER}`, `${VIEWER}:${ALEX}`, `${VIEWER}:${SAM}`]);
  });

  it('scopes to one pair, still in both directions', async () => {
    const settlements = await loadPairCredits(VIEWER, ALEX);
    expect(
      settlements.map((settlement) => `${settlement.fromUserId}:${settlement.toUserId}`).sort(),
    ).toEqual([`${ALEX}:${VIEWER}`, `${VIEWER}:${ALEX}`]);
  });
});

describe('getCreditOnlyPairs', () => {
  it('returns a zero-net pair when credit survives after every share closes', async () => {
    seedSettlement({ fromUserId: ALEX, toUserId: VIEWER, amount: '10.00' });

    const pairs = await getPairBalances(VIEWER);
    expect(pairs).toHaveLength(0);

    const credits = summarizePairCredits(VIEWER, await loadPairCredits(VIEWER));
    const creditOnly = await getCreditOnlyPairs(pairs, credits);

    expect(creditOnly).toHaveLength(1);
    expect(creditOnly[0].counterparty.id).toBe(ALEX);
    expect(creditOnly[0].counterparty.name).toBe('Alex');
    expect(creditOnly[0].net.toFixed(2)).toBe('0.00');
    expect(creditOnly[0].amountOwedToMe.toFixed(2)).toBe('0.00');
    expect(creditOnly[0].amountIOwe.toFixed(2)).toBe('0.00');
  });

  it('does not duplicate a counterparty that still has an open balance', async () => {
    seedSplit({ id: 'alex-owes', debtorId: ALEX, payerId: VIEWER, amount: '20.00' });
    seedSettlement({ fromUserId: ALEX, toUserId: VIEWER, amount: '10.00' });

    const pairs = await getPairBalances(VIEWER);
    const credits = summarizePairCredits(VIEWER, await loadPairCredits(VIEWER));
    const creditOnly = await getCreditOnlyPairs(pairs, credits);

    expect(pairs).toHaveLength(1);
    expect(creditOnly).toHaveLength(0);
  });

  it('omits a deleted counterparty', async () => {
    seedSettlement({ fromUserId: ALEX, toUserId: VIEWER, amount: '10.00' });
    fake.state.users.find((user) => user.id === ALEX)!.deletedAt = new Date();

    const credits = summarizePairCredits(VIEWER, await loadPairCredits(VIEWER));
    expect(await getCreditOnlyPairs([], credits)).toHaveLength(0);
  });
});

describe('getPairDetail credits', () => {
  it("keeps another counterparty's credit out of a pair's ledger", async () => {
    seedSplit({ id: 'alex-owes', debtorId: ALEX, payerId: VIEWER, amount: '100.00' });
    seedSplit({ id: 'viewer-owes', debtorId: VIEWER, payerId: ALEX, amount: '30.00' });

    seedSettlement({ fromUserId: VIEWER, toUserId: ALEX, amount: '25.00', currency: 'USD' });
    seedSettlement({ fromUserId: ALEX, toUserId: VIEWER, amount: '10.00' });
    seedSettlement({ fromUserId: VIEWER, toUserId: SAM, amount: '50.00' });
    seedSettlement({ fromUserId: SAM, toUserId: VIEWER, amount: '50.00' });
    seedSettlement({ fromUserId: ALEX, toUserId: SAM, amount: '99.00' });

    const detail = await getPairDetail(VIEWER, ALEX);
    expect(detail).not.toBeNull();

    const credits = creditRows(detail!);
    // Only Alex's credit, in both directions and both currencies.
    expect(credits.map((row) => row.id.split(':')[1])).toEqual([ALEX, ALEX]);
    expect(
      credits.map((row) => `${row.currency}:${row.inViewersFavor}:${row.amount.toFixed(2)}`).sort(),
    ).toEqual(['HKD:false:10.00', 'USD:true:25.00']);
    expect(credits.some((row) => row.id.includes(SAM))).toBe(false);

    // Credit is displayed beside the balance, never netted into it.
    expect(detail!.net.toFixed(2)).toBe('70.00');
    expect(detail!.ledger.currentBalance.toFixed(2)).toBe('70.00');
  });

  it('returns a zero-net ledger for a credit-only pair', async () => {
    seedSplit({
      id: 'closed',
      debtorId: ALEX,
      payerId: VIEWER,
      amount: '40.00',
      settledAmount: '40.00',
      date: new Date('2026-10-20T00:00:00Z'),
    });
    seedSettlement({
      fromUserId: VIEWER,
      toUserId: ALEX,
      amount: '25.00',
      occurredAt: new Date('2026-11-05T00:00:00Z'),
    });

    const detail = await getPairDetail(VIEWER, ALEX);
    expect(detail).not.toBeNull();
    expect(detail!.net.isZero()).toBe(true);
    expect(detail!.ledger.currentBalance.isZero()).toBe(true);
    expect(detail!.ledger.openRows.map((row) => row.kind)).toEqual(['credit']);
    expect(detail!.ledger.closedRows.map((row) => row.id)).toEqual(['closed']);
    expect(detail!.ledger.settledTogether.toFixed(2)).toBe('40.00');
    expect(detail!.ledger.firstDate).toEqual(new Date('2026-10-20T00:00:00Z'));
    expect(detail!.ledger.lastDate).toEqual(new Date('2026-11-05T00:00:00Z'));
  });

  it('returns null when every share is closed and no credit remains', async () => {
    seedSplit({
      id: 'closed',
      debtorId: ALEX,
      payerId: VIEWER,
      amount: '40.00',
      settledAmount: '40.00',
    });
    // Fully allocated to the closed share: nothing is credit.
    seedSettlement({ fromUserId: VIEWER, toUserId: ALEX, amount: '40.00', allocated: '40.00' });

    expect(await getPairDetail(VIEWER, ALEX)).toBeNull();
  });
});

describe('getPairDetail self shares', () => {
  it('ignores a positive payer self-share beside ordinary pair rows', async () => {
    // A production-shaped self-share: viewer pays, viewer's own share is 92.01.
    // It is not a pair share and must never reach the pair ledger or its net.
    seedSplit({ id: 'self', debtorId: VIEWER, payerId: VIEWER, amount: '92.01' });
    seedSplit({ id: 'alex-owes', debtorId: ALEX, payerId: VIEWER, amount: '100.00' });
    seedSplit({
      id: 'viewer-owes',
      debtorId: VIEWER,
      payerId: ALEX,
      amount: '30.00',
      date: new Date('2026-10-20T00:00:00Z'),
    });
    seedSettlement({
      fromUserId: VIEWER,
      toUserId: ALEX,
      amount: '25.00',
      occurredAt: new Date('2026-11-05T00:00:00Z'),
    });

    const detail = await getPairDetail(VIEWER, ALEX);
    expect(detail).not.toBeNull();

    expect(detail!.net.toFixed(2)).toBe('70.00');
    expect(detail!.ledger.currentBalance.toFixed(2)).toBe('70.00');
    expect(detail!.ledger.openRows.map((row) => row.id)).toEqual([
      `credit:${ALEX}:HKD:me`,
      'alex-owes',
      'viewer-owes',
    ]);
    expect(detail!.ledger.closedRows).toEqual([]);
    expect(detail!.ledger.settledTogether.toFixed(2)).toBe('0.00');

    const credits = creditRows(detail!);
    expect(credits.map((row) => `${row.currency}:${row.amount.toFixed(2)}`)).toEqual(['HKD:25.00']);
  });

  it('creates no pair ledger from a self-share alone', async () => {
    seedSplit({ id: 'self', debtorId: VIEWER, payerId: VIEWER, amount: '92.01' });

    expect(await getPairDetail(VIEWER, ALEX)).toBeNull();
  });
});

describe('group simplified pair balances', () => {
  it('adds a simplified group transfer to pair balances and details', async () => {
    seedGroup({
      id: 'group-1',
      name: 'tamchelgel',
      memberIds: [VIEWER, ALEX, SAM],
      expenses: [
        {
          amount: '300.00',
          paidById: ALEX,
          splits: [
            { userId: VIEWER, amount: '100.00' },
            { userId: ALEX, amount: '100.00' },
            { userId: SAM, amount: '100.00' },
          ],
        },
      ],
    });

    const pairs = await getPairBalances(VIEWER);
    const alexPair = pairs.find((pair) => pair.counterparty.id === ALEX);
    expect(alexPair?.amountIOwe.toFixed(2)).toBe('100.00');
    expect(alexPair?.iOweCount).toBe(1);

    const detail = await getPairDetail(VIEWER, ALEX);
    expect(detail).not.toBeNull();
    expect(detail!.net.toFixed(2)).toBe('-100.00');
    expect(detail!.groupBalances).toEqual([
      {
        groupId: 'group-1',
        groupName: 'tamchelgel',
        currency: 'HKD',
        direction: 'iOweThem',
        amount: 100,
        convertedAmount: 100,
        settleable: true,
      },
    ]);
    expect(detail!.items.find((item) => item.groupId === 'group-1')?.settleable).toBe(true);
    // The direct ledger stays direct-only; the group row lives beside it.
    expect(detail!.ledger.openRows).toEqual([]);
    expect(detail!.items.some((item) => item.groupId === 'group-1')).toBe(true);
  });

  it('drops the group balance once a group payment squares it', async () => {
    seedGroup({
      id: 'group-1',
      name: 'tamchelgel',
      memberIds: [VIEWER, ALEX],
      expenses: [
        {
          amount: '100.00',
          paidById: ALEX,
          splits: [
            { userId: VIEWER, amount: '50.00' },
            { userId: ALEX, amount: '50.00' },
          ],
        },
      ],
      payments: [{ id: 'gp-1', fromUserId: VIEWER, toUserId: ALEX, amount: '50.00' }],
    });

    expect(await getPairBalances(VIEWER)).toEqual([]);
    expect(await getPairDetail(VIEWER, ALEX)).toBeNull();
  });

  it('does not include group payments as pair credit', async () => {
    seedSettlement({
      fromUserId: VIEWER,
      toUserId: ALEX,
      amount: '50.00',
      groupId: 'group-1',
    });

    expect(await loadPairCredits(VIEWER, ALEX)).toEqual([]);
  });

  it('converts group plan rows to the viewer home currency using target-aware rates', async () => {
    seedGroup({
      id: 'group-1',
      name: 'trip',
      sharedCurrency: 'USD',
      memberIds: [VIEWER, ALEX],
      expenses: [
        {
          amount: '100.00',
          paidById: ALEX,
          currency: 'USD',
          rate: '7.8',
          rateToCurrency: 'USD',
          splits: [
            { userId: VIEWER, amount: '50.00' },
            { userId: ALEX, amount: '50.00' },
          ],
        },
      ],
    });
    vi.mocked(fetchExchangeRateServer).mockResolvedValue({ rate: 7.7 });

    const pairs = await getPairBalances(VIEWER);
    expect(fetchExchangeRateServer).toHaveBeenCalledWith('USD', 'HKD');
    expect(pairs[0]?.amountIOwe.toFixed(2)).toBe('385.00');

    const detail = await getPairDetail(VIEWER, ALEX);
    expect(detail?.net.toFixed(2)).toBe('-385.00');
    expect(detail?.groupBalances[0]?.convertedAmount).toBe(385);
  });

  it('uses the canonical converted plan when building group pair rows', async () => {
    seedGroup({
      id: 'group-1',
      name: 'trip',
      sharedCurrency: 'HKD',
      memberIds: [VIEWER, ALEX, SAM],
      expenses: [
        {
          amount: '100.00',
          paidById: ALEX,
          currency: 'USD',
          rate: '7.8',
          rateToCurrency: 'HKD',
          splits: [
            { userId: VIEWER, amount: '50.00' },
            { userId: ALEX, amount: '50.00' },
          ],
        },
        {
          amount: '390.00',
          paidById: SAM,
          currency: 'HKD',
          splits: [{ userId: ALEX, amount: '390.00' }],
        },
      ],
    });

    const pairs = await getPairBalances(VIEWER);
    expect(pairs.map((pair) => [pair.counterparty.id, pair.amountIOwe.toFixed(2)])).toEqual([
      [SAM, '390.00'],
    ]);

    const detail = await getPairDetail(VIEWER, SAM);
    expect(detail?.net.toFixed(2)).toBe('-390.00');
    expect(await getPairDetail(VIEWER, ALEX)).toBeNull();
  });

  it('marks a group row unconverted when no rate resolves instead of faking 1:1', async () => {
    seedGroup({
      id: 'group-1',
      name: 'trip',
      sharedCurrency: 'USD',
      memberIds: [VIEWER, ALEX],
      expenses: [
        {
          amount: '100.00',
          paidById: ALEX,
          currency: 'EUR',
          splits: [
            { userId: VIEWER, amount: '50.00' },
            { userId: ALEX, amount: '50.00' },
          ],
        },
      ],
    });
    vi.mocked(fetchExchangeRateServer).mockResolvedValue({ error: 'offline' });

    const pairs = await getPairBalances(VIEWER);
    expect(pairs).toHaveLength(1);
    expect(pairs[0]?.net.toFixed(2)).toBe('0.00');
    expect(pairs[0]?.conversionUnavailable).toBe(true);

    const detail = await getPairDetail(VIEWER, ALEX);
    expect(detail?.items[0]?.myShare).toBe(50);
    expect(detail?.items[0]?.convertedAmount).toBeNull();
    expect(detail?.items[0]?.settleable).toBe(false);
    expect(detail?.groupBalances[0]?.settleable).toBe(false);
    expect(detail?.conversionUnavailable).toBe(true);
  });
});

describe('direct foreign rate targets', () => {
  it('uses a stored rate only when it targets the viewer currency', async () => {
    fake.state.users.find((user) => user.id === VIEWER)!.currency = 'HKD';
    seedSplit({
      id: 'alex-owes',
      debtorId: ALEX,
      payerId: VIEWER,
      amount: '100.00',
      currency: 'USD',
      rate: '7.8',
      rateToCurrency: 'HKD',
    });
    seedSplit({
      id: 'alex-owes-eur',
      debtorId: ALEX,
      payerId: VIEWER,
      amount: '100.00',
      currency: 'EUR',
      rate: '8.5',
      rateToCurrency: 'GBP',
      date: new Date('2026-11-02T00:00:00Z'),
    });
    vi.mocked(fetchExchangeRateServer).mockResolvedValue({ rate: 8.7 });

    const pairs = await getPairBalances(VIEWER);

    expect(fetchExchangeRateServer).toHaveBeenCalledWith('EUR', 'HKD');
    expect(pairs[0]?.amountOwedToMe.toFixed(2)).toBe('1650.00');
  });

  it('omits an unconvertible direct row from totals but keeps its native amount', async () => {
    seedSplit({
      id: 'alex-owes',
      debtorId: ALEX,
      payerId: VIEWER,
      amount: '100.00',
      currency: 'EUR',
      rate: '8.5',
      rateToCurrency: 'GBP',
    });
    vi.mocked(fetchExchangeRateServer).mockResolvedValue({ error: 'offline' });

    const pairs = await getPairBalances(VIEWER);
    expect(pairs).toHaveLength(1);
    expect(pairs[0]?.net.toFixed(2)).toBe('0.00');
    expect(pairs[0]?.conversionUnavailable).toBe(true);

    const detail = await getPairDetail(VIEWER, ALEX);
    expect(detail?.items[0]?.theirShare).toBe(100);
    expect(detail?.items[0]?.convertedAmount).toBeNull();
    expect(detail?.ledger.conversionUnavailable).toBe(true);
  });
});
