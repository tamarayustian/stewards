import type { Currency } from '@/lib/currencies';
import { validateCurrency } from '@/lib/currencies';
import { Prisma as PrismaValue } from '@/lib/generated/prisma/browser';
import {
  isUsableRate,
  latestStoredGroupRate,
  type GroupCurrencyRate,
  type GroupExpenseRateSource,
} from '@/lib/group-currency';
import { fetchExchangeRateServer } from '@/lib/rates-server';

export type FetchExchangeRate = (
  from: Currency,
  to: Currency,
) => Promise<{ rate: number } | { error: string }>;

export type ExpenseRateResolver = (
  currency: string,
  stored?: Pick<GroupExpenseRateSource, 'rate' | 'rateToCurrency'> | null,
) => Promise<GroupCurrencyRate | null>;

async function fetchUsableRate(
  currency: string,
  targetCurrency: string,
  fetchRate: FetchExchangeRate,
): Promise<GroupCurrencyRate | null> {
  const source = validateCurrency(currency);
  const target = validateCurrency(targetCurrency);
  if (!source || !target) return null;

  try {
    const fetched = await fetchRate(source, target);
    if ('error' in fetched || !Number.isFinite(fetched.rate) || fetched.rate <= 0) {
      return null;
    }
    // Decimal normalizes the numeric rate to plain decimal text.
    const rate = new PrismaValue.Decimal(fetched.rate).toString();
    return isUsableRate(rate) ? { rate, toCurrency: targetCurrency } : null;
  } catch {
    return null;
  }
}

/**
 * Resolver for a single row's stored rate into `targetCurrency`. A stored rate
 * is used only when its recorded target matches; otherwise the fallback lookup
 * runs at most once per source currency for this request.
 */
export function createExpenseRateResolver(
  targetCurrency: string,
  fetchRate: FetchExchangeRate = fetchExchangeRateServer,
): ExpenseRateResolver {
  const fallbacks = new Map<string, Promise<GroupCurrencyRate | null>>();

  return async (currency, stored) => {
    if (currency === targetCurrency) {
      return { rate: '1', toCurrency: targetCurrency };
    }
    if (stored && stored.rateToCurrency === targetCurrency && isUsableRate(stored.rate)) {
      return { rate: stored.rate.trim(), toCurrency: targetCurrency };
    }

    let pending = fallbacks.get(currency);
    if (!pending) {
      pending = fetchUsableRate(currency, targetCurrency, fetchRate);
      fallbacks.set(currency, pending);
    }
    return pending;
  };
}

/**
 * Resolve one conversion rate per expense currency into `sharedCurrency`.
 *
 * Same currency is 1; otherwise prefer the latest stored expense rate whose
 * `rateToCurrency` matches `sharedCurrency`; otherwise fall back to the server
 * rate service. A failed lookup resolves to `null` and never throws.
 * `extraCurrencies` covers plan/payment currencies that may not appear as an
 * expense row.
 */
export async function resolveGroupCurrencyRates(
  expenses: readonly GroupExpenseRateSource[],
  sharedCurrency: string,
  fetchRate: FetchExchangeRate = fetchExchangeRateServer,
  extraCurrencies: readonly string[] = [],
): Promise<Map<string, GroupCurrencyRate | null>> {
  const currencies = [
    ...new Set([...expenses.map((expense) => expense.currency), ...extraCurrencies]),
  ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const rates = new Map<string, GroupCurrencyRate | null>();

  for (const currency of currencies) {
    if (currency === sharedCurrency) {
      rates.set(currency, { rate: '1', toCurrency: sharedCurrency });
      continue;
    }

    const stored = latestStoredGroupRate(expenses, currency, sharedCurrency);
    if (stored) {
      rates.set(currency, stored);
      continue;
    }

    rates.set(currency, await fetchUsableRate(currency, sharedCurrency, fetchRate));
  }

  return rates;
}
