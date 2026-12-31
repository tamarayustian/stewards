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

/**
 * Resolve one conversion rate per expense currency into `sharedCurrency`.
 *
 * Same currency is 1; otherwise prefer the latest stored expense rate whose
 * `rateToCurrency` matches `sharedCurrency`; otherwise fall back to the server
 * rate service. A failed lookup resolves to `null` and never throws.
 */
export async function resolveGroupCurrencyRates(
  expenses: readonly GroupExpenseRateSource[],
  sharedCurrency: string,
  fetchRate: FetchExchangeRate = fetchExchangeRateServer,
): Promise<Map<string, GroupCurrencyRate | null>> {
  const currencies = [...new Set(expenses.map((expense) => expense.currency))].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  const rates = new Map<string, GroupCurrencyRate | null>();
  const target = validateCurrency(sharedCurrency);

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

    const source = validateCurrency(currency);
    if (!source || !target) {
      rates.set(currency, null);
      continue;
    }

    try {
      const fetched = await fetchRate(source, target);
      if ('error' in fetched || !Number.isFinite(fetched.rate) || fetched.rate <= 0) {
        rates.set(currency, null);
        continue;
      }
      // Decimal normalizes the numeric rate to plain decimal text.
      const rate = new PrismaValue.Decimal(fetched.rate).toString();
      rates.set(currency, isUsableRate(rate) ? { rate, toCurrency: sharedCurrency } : null);
    } catch {
      rates.set(currency, null);
    }
  }

  return rates;
}
