import type { GroupCurrencyRate } from './group-currency';
import { resolveGroupCurrencyRates, type FetchExchangeRate } from './group-currency-rates';
import { buildGroupConvertedPlan, type GroupConvertedPlan } from './group-converted-plan';
import type { GroupLedgerData } from './group-ledger-queries';
import { fetchExchangeRateServer } from './rates-server';

export type GroupConvertedPlanSource = Pick<
  GroupLedgerData,
  'sharedCurrency' | 'expenses' | 'snapshotExpenses' | 'payments' | 'names'
>;

/**
 * Resolve rates into the group shared currency and build both the canonical
 * converted plan and the read-only native expense plan.
 */
export async function resolveGroupConvertedPlan(
  data: GroupConvertedPlanSource,
  fetchRate: FetchExchangeRate = fetchExchangeRateServer,
): Promise<{ converted: GroupConvertedPlan; rates: Map<string, GroupCurrencyRate | null> }> {
  const extraCurrencies = [...new Set(data.payments.map((payment) => payment.currency))];
  const rates = await resolveGroupCurrencyRates(
    data.expenses,
    data.sharedCurrency,
    fetchRate,
    extraCurrencies,
  );
  const converted = buildGroupConvertedPlan({
    expenses: data.snapshotExpenses,
    payments: data.payments,
    names: data.names,
    sharedCurrency: data.sharedCurrency,
    rates,
  });
  return { converted, rates };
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
