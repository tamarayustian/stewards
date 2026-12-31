import { latestStoredGroupRate, type GroupCurrencyRate } from './group-currency';
import { resolveGroupCurrencyRates, type FetchExchangeRate } from './group-currency-rates';
import { buildGroupConvertedPlan, type GroupConvertedPlan } from './group-converted-plan';
import type { GroupLedgerData } from './group-ledger-queries';
import { fetchExchangeRateServer } from './rates-server';

export type GroupConvertedPlanSource = Pick<
  GroupLedgerData,
  'sharedCurrency' | 'expenses' | 'snapshotExpenses' | 'payments' | 'names'
>;

function hasNonSharedPayments(data: GroupConvertedPlanSource): boolean {
  return data.payments.some((payment) => payment.currency !== data.sharedCurrency);
}

function buildEffectiveRates(
  data: GroupConvertedPlanSource,
  prefetchedRates: ReadonlyMap<string, GroupCurrencyRate | null>,
): Map<string, GroupCurrencyRate | null> {
  const currencies = [
    ...new Set([
      ...data.expenses.map((expense) => expense.currency),
      ...data.payments.map((payment) => payment.currency),
    ]),
  ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const rates = new Map<string, GroupCurrencyRate | null>();

  for (const currency of currencies) {
    if (currency === data.sharedCurrency) {
      rates.set(currency, { rate: '1', toCurrency: data.sharedCurrency });
      continue;
    }
    const stored = latestStoredGroupRate(data.expenses, currency, data.sharedCurrency);
    if (stored) {
      rates.set(currency, stored);
      continue;
    }
    const prefetched = prefetchedRates.get(currency);
    rates.set(
      currency,
      prefetched && prefetched.toCurrency === data.sharedCurrency ? prefetched : null,
    );
  }

  return rates;
}

/**
 * Build the converted/native plan using rates fetched before a lock was taken.
 * Fresh stored rates are preferred; currencies absent from the prefetched map
 * resolve to null (unavailable) rather than fetching while a lock is held.
 */
export function resolveGroupConvertedPlanWithRates(
  data: GroupConvertedPlanSource,
  prefetchedRates: ReadonlyMap<string, GroupCurrencyRate | null>,
): { converted: GroupConvertedPlan; rates: Map<string, GroupCurrencyRate | null> } {
  const rates = buildEffectiveRates(data, prefetchedRates);
  const converted = buildGroupConvertedPlan({
    expenses: data.snapshotExpenses,
    payments: data.payments,
    names: data.names,
    sharedCurrency: data.sharedCurrency,
    rates,
  });
  return { converted, rates };
}

/**
 * Fetch fallback rates for the group's current active currencies. Call this
 * before opening a locked transaction; the locked transaction then uses
 * `resolveGroupConvertedPlanWithRates` with the result and never hits the
 * network.
 */
export async function prefetchGroupConvertedRates(
  data: GroupConvertedPlanSource,
  fetchRate: FetchExchangeRate = fetchExchangeRateServer,
): Promise<Map<string, GroupCurrencyRate | null>> {
  // Non-shared legacy payments already make the converted view unavailable, so
  // do not spend network lookups on currencies that cannot produce a plan.
  if (hasNonSharedPayments(data)) return new Map();
  const extraCurrencies = [...new Set(data.payments.map((payment) => payment.currency))];
  return resolveGroupCurrencyRates(data.expenses, data.sharedCurrency, fetchRate, extraCurrencies);
}

/**
 * Resolve rates into the group shared currency and build both the canonical
 * converted plan and the read-only native expense plan.
 */
export async function resolveGroupConvertedPlan(
  data: GroupConvertedPlanSource,
  fetchRate: FetchExchangeRate = fetchExchangeRateServer,
): Promise<{ converted: GroupConvertedPlan; rates: Map<string, GroupCurrencyRate | null> }> {
  if (hasNonSharedPayments(data)) {
    return resolveGroupConvertedPlanWithRates(data, new Map());
  }
  const prefetched = await prefetchGroupConvertedRates(data, fetchRate);
  return resolveGroupConvertedPlanWithRates(data, prefetched);
}

/** Memoizes rate lookups across groups in one page render. */
export function createCachedRateFetch(): FetchExchangeRate {
  const cache = new Map<string, ReturnType<FetchExchangeRate>>();
  return (from, to) => {
    const key = `${from}:${to}`;
    let pending = cache.get(key);
    if (!pending) {
      pending = fetchExchangeRateServer(from, to);
      cache.set(key, pending);
    }
    return pending;
  };
}
