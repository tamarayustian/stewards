import { Prisma } from '@/lib/generated/prisma/client';
import { isUsableRate } from '@/lib/group-currency';

/**
 * Converts an amount stored in an expense's currency to the viewer's home
 * currency using a resolved rate targeting that viewer currency. Same-currency
 * rows keep the amount as-is; a missing or invalid rate returns null rather
 * than fabricating a 1:1 conversion.
 */
export function toViewerCurrency(
  amount: Prisma.Decimal,
  expenseCurrency: string,
  rate: string | null,
  viewerCurrency: string,
): Prisma.Decimal | null {
  if (expenseCurrency === viewerCurrency) return amount;
  if (!isUsableRate(rate)) return null;
  return amount.mul(new Prisma.Decimal(rate.trim()));
}
