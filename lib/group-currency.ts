import { Prisma as PrismaValue } from '@/lib/generated/prisma/browser';

/**
 * Group shared-currency rate helpers.
 *
 * A stored expense rate is only usable for a target when its recorded
 * `rateToCurrency` matches the desired display currency. Missing or invalid
 * rates stay missing: callers must not fabricate a 1:1 conversion.
 */

export type GroupExpenseRateSource = {
  currency: string;
  rate: string | null;
  rateToCurrency: string | null;
  createdAt: Date;
};

export type GroupCurrencyRate = {
  rate: string;
  toCurrency: string;
};

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function isUsableRate(rate: unknown): rate is string {
  if (typeof rate !== 'string') return false;
  const trimmed = rate.trim();
  if (trimmed === '') return false;
  try {
    return new PrismaValue.Decimal(trimmed).gt(0);
  } catch {
    return false;
  }
}

/**
 * Latest active expense rate for `currency` whose recorded target matches
 * `targetCurrency`. Same createdAt tie rule as `buildGroupLedger`: equal
 * timestamps prefer the lexicographically greater rate text.
 */
export function latestStoredGroupRate(
  expenses: readonly GroupExpenseRateSource[],
  currency: string,
  targetCurrency: string,
): GroupCurrencyRate | null {
  let best: { at: Date; rate: string } | null = null;

  for (const expense of expenses) {
    if (expense.currency !== currency) continue;
    if (expense.rateToCurrency !== targetCurrency) continue;
    if (!isUsableRate(expense.rate)) continue;
    const rate = expense.rate.trim();
    const at = expense.createdAt;
    if (
      !best ||
      at.getTime() > best.at.getTime() ||
      (at.getTime() === best.at.getTime() && compareText(rate, best.rate) > 0)
    ) {
      best = { at, rate };
    }
  }

  return best ? { rate: best.rate, toCurrency: targetCurrency } : null;
}

/**
 * Convert integer minor units with exact decimal math, rounding half-up to
 * integer minor units. Throws on a missing/invalid rate rather than guessing.
 */
export function convertCents(amountCents: number, rate: string): number {
  if (!isUsableRate(rate)) {
    throw new Error(`Invalid conversion rate: ${String(rate)}`);
  }
  return new PrismaValue.Decimal(amountCents)
    .mul(new PrismaValue.Decimal(rate.trim()))
    .toDecimalPlaces(0, PrismaValue.Decimal.ROUND_HALF_UP)
    .toNumber();
}

/**
 * Convert minor units from `currency` into `targetCurrency` using a resolved
 * rate entry. Same-currency is exact; missing, invalid or wrong-target entries
 * return null instead of fabricating a rate.
 */
export function convertCentsToTarget(
  amountCents: number,
  currency: string,
  targetCurrency: string,
  entry: GroupCurrencyRate | null | undefined,
): number | null {
  if (currency === targetCurrency) return amountCents;
  if (!entry || entry.toCurrency !== targetCurrency) return null;
  try {
    return convertCents(amountCents, entry.rate);
  } catch {
    return null;
  }
}
