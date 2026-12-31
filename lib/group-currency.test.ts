import { describe, expect, it, vi } from 'vitest';

import { convertCents, latestStoredGroupRate, type GroupExpenseRateSource } from './group-currency';
import {
  fallbackHomeCurrency,
  planExpenseRateTargetBackfill,
  planGroupCurrencyBackfill,
  runGroupCurrencyBackfill,
  type GroupCurrencyBackfillExpense,
  type GroupCurrencyBackfillGroup,
} from './group-currency-backfill';
import { createExpenseRateResolver, resolveGroupCurrencyRates } from './group-currency-rates';

vi.mock('@/lib/rates-server', () => ({ fetchExchangeRateServer: vi.fn() }));

const day = (n: number) => new Date(Date.UTC(2026, 0, n));

function source(
  currency: string,
  rate: string | null,
  rateToCurrency: string | null,
  date: Date,
): GroupExpenseRateSource {
  return { currency, rate, rateToCurrency, createdAt: date };
}

describe('latestStoredGroupRate', () => {
  it('picks the latest matching-target rate and ignores mismatched targets', () => {
    const expenses = [
      source('CNY', '1.10', 'HKD', day(1)),
      source('CNY', '1.20', 'USD', day(4)),
      source('CNY', '1.15', 'HKD', day(2)),
      source('CNY', null, 'HKD', day(5)),
      source('USD', '7.80', 'HKD', day(6)),
    ];

    expect(latestStoredGroupRate(expenses, 'CNY', 'HKD')).toEqual({
      rate: '1.15',
      toCurrency: 'HKD',
    });
    expect(latestStoredGroupRate(expenses, 'CNY', 'USD')).toEqual({
      rate: '1.20',
      toCurrency: 'USD',
    });
    expect(latestStoredGroupRate(expenses, 'CNY', 'EUR')).toBeNull();
    expect(latestStoredGroupRate(expenses, 'JPY', 'HKD')).toBeNull();
  });

  it('ignores legacy rows without a recorded target and invalid rates', () => {
    const expenses = [
      source('CNY', '1.10', null, day(2)),
      source('CNY', 'not-a-rate', 'HKD', day(3)),
      source('CNY', '', 'HKD', day(4)),
      source('CNY', '0', 'HKD', day(5)),
    ];

    expect(latestStoredGroupRate(expenses, 'CNY', 'HKD')).toBeNull();
  });

  it('breaks equal createdAt ties deterministically like buildGroupLedger', () => {
    const expenses = [
      source('CNY', '1.10', 'HKD', day(2)),
      source('CNY', '1.20', 'HKD', day(2)),
      source('CNY', '1.05', 'HKD', day(2)),
    ];

    expect(latestStoredGroupRate(expenses, 'CNY', 'HKD')).toEqual({
      rate: '1.20',
      toCurrency: 'HKD',
    });
    expect(latestStoredGroupRate([...expenses].reverse(), 'CNY', 'HKD')).toEqual({
      rate: '1.20',
      toCurrency: 'HKD',
    });
  });
});

describe('convertCents', () => {
  it('converts with exact decimal math', () => {
    expect(convertCents(1000, '1.177')).toBe(1177);
    expect(convertCents(333, '1.5')).toBe(500);
    expect(convertCents(1, '0.5')).toBe(1);
    expect(convertCents(1, '0.4')).toBe(0);
  });

  it('rounds half-up at the cent boundary', () => {
    expect(convertCents(5, '0.5')).toBe(3);
    expect(convertCents(15, '0.5')).toBe(8);
    expect(convertCents(12345, '1.005')).toBe(12407);
  });

  it('refuses missing or invalid rates instead of fabricating one', () => {
    for (const bad of ['', ' ', 'abc', '0', '-1']) {
      expect(() => convertCents(1000, bad)).toThrow();
    }
  });
});

describe('createExpenseRateResolver', () => {
  it('uses a matching stored target, ignores a mismatched target, and caches the fallback', async () => {
    const fetchRate = vi.fn().mockResolvedValue({ rate: 0.13 });
    const resolve = createExpenseRateResolver('HKD', fetchRate);

    expect(await resolve('HKD', null)).toEqual({ rate: '1', toCurrency: 'HKD' });
    expect(await resolve('CNY', { rate: '1.15', rateToCurrency: 'HKD' })).toEqual({
      rate: '1.15',
      toCurrency: 'HKD',
    });
    expect(await resolve('CNY', { rate: '0.16', rateToCurrency: 'USD' })).toEqual({
      rate: '0.13',
      toCurrency: 'HKD',
    });
    expect(await resolve('CNY', { rate: null, rateToCurrency: null })).toEqual({
      rate: '0.13',
      toCurrency: 'HKD',
    });

    expect(fetchRate).toHaveBeenCalledTimes(1);
    expect(fetchRate).toHaveBeenCalledWith('CNY', 'HKD');
  });

  it('returns null when the fallback fails and never fabricates 1:1', async () => {
    const resolve = createExpenseRateResolver('HKD', vi.fn().mockResolvedValue({ error: 'down' }));
    expect(await resolve('CNY', { rate: '1.15', rateToCurrency: 'USD' })).toBeNull();
  });
});

describe('resolveGroupCurrencyRates', () => {
  it('uses a matching stored rate without fetching', async () => {
    const fetchRate = vi.fn();
    const rates = await resolveGroupCurrencyRates(
      [source('CNY', '1.15', 'HKD', day(2)), source('CNY', '1.20', 'USD', day(3))],
      'HKD',
      fetchRate,
    );

    expect(rates.get('CNY')).toEqual({ rate: '1.15', toCurrency: 'HKD' });
    expect(fetchRate).not.toHaveBeenCalled();
  });

  it('returns rate 1 for the shared currency without fetching', async () => {
    const fetchRate = vi.fn();
    const rates = await resolveGroupCurrencyRates(
      [source('HKD', null, null, day(1))],
      'HKD',
      fetchRate,
    );

    expect(rates.get('HKD')).toEqual({ rate: '1', toCurrency: 'HKD' });
    expect(fetchRate).not.toHaveBeenCalled();
  });

  it('falls back to the fetcher when the stored target does not match', async () => {
    const fetchRate = vi.fn().mockResolvedValue({ rate: 0.129 });
    const rates = await resolveGroupCurrencyRates(
      [source('CNY', '1.15', 'USD', day(2))],
      'HKD',
      fetchRate,
    );

    expect(fetchRate).toHaveBeenCalledWith('CNY', 'HKD');
    expect(rates.get('CNY')).toEqual({ rate: '0.129', toCurrency: 'HKD' });
  });

  it('falls back to the server fetcher by default and maps errors to null', async () => {
    const { fetchExchangeRateServer } = await import('@/lib/rates-server');
    vi.mocked(fetchExchangeRateServer).mockResolvedValue({ error: 'boom' });

    const rates = await resolveGroupCurrencyRates(
      [source('USD', '7.8', 'HKD', day(1)), source('JPY', null, null, day(1))],
      'HKD',
    );

    expect(rates.get('USD')).toEqual({ rate: '7.8', toCurrency: 'HKD' });
    expect(rates.get('JPY')).toBeNull();
    expect(fetchExchangeRateServer).toHaveBeenCalledWith('JPY', 'HKD');
  });

  it('includes extra plan/payment currencies in the resolved map', async () => {
    const fetchRate = vi.fn().mockResolvedValue({ rate: 7.8 });
    const rates = await resolveGroupCurrencyRates([], 'HKD', fetchRate, ['USD']);

    expect(fetchRate).toHaveBeenCalledWith('USD', 'HKD');
    expect(rates.get('USD')).toEqual({ rate: '7.8', toCurrency: 'HKD' });
  });

  it('returns null rather than throwing when the fetcher throws or rejects the rate', async () => {
    const throwing = vi.fn().mockRejectedValue(new Error('network'));
    const invalid = vi.fn().mockResolvedValue({ rate: 0 });
    const expenses = [source('JPY', null, null, day(1))];

    expect((await resolveGroupCurrencyRates(expenses, 'HKD', throwing)).get('JPY')).toBeNull();
    expect((await resolveGroupCurrencyRates(expenses, 'HKD', invalid)).get('JPY')).toBeNull();
  });
});

const owner = (currency: string) => ({
  userId: 'u-owner',
  role: 'owner',
  joinedAt: day(1),
  user: { currency },
});

function group(
  id: string,
  sharedCurrency: string,
  members: GroupCurrencyBackfillGroup['members'],
): GroupCurrencyBackfillGroup {
  return { id, sharedCurrency, members };
}

function rateExpense(
  id: string,
  rate: string | null,
  rateToCurrency: string | null,
  currency = 'HKD',
): GroupCurrencyBackfillExpense {
  return { id, rate, rateToCurrency, paidBy: { currency } };
}

function memoryBackfillStore(
  groups: GroupCurrencyBackfillGroup[],
  expenses: GroupCurrencyBackfillExpense[],
) {
  const applyGroupUpdates = vi.fn(
    async (updates: readonly { groupId: string; currency: string }[]) => {
      for (const update of updates) {
        const target = groups.find((g) => g.id === update.groupId);
        if (target) target.sharedCurrency = update.currency;
      }
    },
  );
  const applyExpenseUpdates = vi.fn(
    async (updates: readonly { expenseId: string; currency: string }[]) => {
      for (const update of updates) {
        const target = expenses.find((e) => e.id === update.expenseId);
        if (target) target.rateToCurrency = update.currency;
      }
    },
  );

  return {
    groups,
    expenses,
    applyGroupUpdates,
    applyExpenseUpdates,
    store: {
      listGroups: async () => groups,
      listExpenseRates: async () => expenses,
      applyGroupUpdates,
      applyExpenseUpdates,
    },
  };
}

describe('planGroupCurrencyBackfill', () => {
  it('uses the owner current currency and falls back to HKD', () => {
    const plan = planGroupCurrencyBackfill([
      group('g1', 'HKD', [owner('USD')]),
      group('g2', 'USD', [
        { userId: 'm', role: 'member', joinedAt: day(1), user: { currency: 'EUR' } },
      ]),
      group('g3', 'HKD', [owner('HKD')]),
      group('g4', 'USD', [owner('bogus')]),
    ]);

    expect(plan).toEqual([
      { groupId: 'g1', currency: 'USD' },
      { groupId: 'g2', currency: 'HKD' },
      { groupId: 'g4', currency: 'HKD' },
    ]);
    expect(fallbackHomeCurrency(null)).toBe('HKD');
  });
});

describe('planExpenseRateTargetBackfill', () => {
  it('fills only null targets on rows with a rate', () => {
    const plan = planExpenseRateTargetBackfill([
      rateExpense('e1', '1.15', null, 'HKD'),
      rateExpense('e2', '1.15', 'HKD', 'JPY'),
      rateExpense('e3', null, null, 'JPY'),
      rateExpense('e4', '0.9', null, 'USD'),
      rateExpense('e5', '0.9', null, 'bogus'),
    ]);

    expect(plan).toEqual([
      { expenseId: 'e1', currency: 'HKD' },
      { expenseId: 'e4', currency: 'USD' },
      { expenseId: 'e5', currency: 'HKD' },
    ]);
  });
});

describe('runGroupCurrencyBackfill', () => {
  it('writes planned updates and is idempotent on rerun', async () => {
    const { store, groups, expenses, applyGroupUpdates, applyExpenseUpdates } = memoryBackfillStore(
      [group('g1', 'HKD', [owner('USD')]), group('g2', 'HKD', [owner('HKD')])],
      [rateExpense('e1', '1.15', null, 'HKD'), rateExpense('e2', '1', 'USD', 'HKD')],
    );

    const first = await runGroupCurrencyBackfill(store, { dryRun: false, log: () => {} });
    expect(first).toEqual({ groups: 1, expenses: 1 });
    expect(groups[0].sharedCurrency).toBe('USD');
    expect(groups[1].sharedCurrency).toBe('HKD');
    expect(expenses[0].rateToCurrency).toBe('HKD');
    expect(expenses[1].rateToCurrency).toBe('USD');
    expect(applyGroupUpdates).toHaveBeenCalledTimes(1);
    expect(applyExpenseUpdates).toHaveBeenCalledTimes(1);

    const second = await runGroupCurrencyBackfill(store, { dryRun: false, log: () => {} });
    expect(second).toEqual({ groups: 0, expenses: 0 });
    expect(applyGroupUpdates).toHaveBeenCalledTimes(1);
    expect(applyExpenseUpdates).toHaveBeenCalledTimes(1);
  });

  it('a dry run writes nothing', async () => {
    const { store, groups, expenses, applyGroupUpdates, applyExpenseUpdates } = memoryBackfillStore(
      [group('g1', 'HKD', [owner('USD')])],
      [rateExpense('e1', '1.15', null, 'HKD')],
    );

    const result = await runGroupCurrencyBackfill(store, { dryRun: true, log: () => {} });

    expect(result).toEqual({ groups: 1, expenses: 1 });
    expect(applyGroupUpdates).not.toHaveBeenCalled();
    expect(applyExpenseUpdates).not.toHaveBeenCalled();
    expect(groups[0].sharedCurrency).toBe('HKD');
    expect(expenses[0].rateToCurrency).toBeNull();
  });
});
