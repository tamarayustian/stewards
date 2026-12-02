import type { PairCredit } from '@/lib/outstanding';

/**
 * Credit is money already transferred that no open share needed. It is shown
 * beside a pair's net, never added to it, so both views need the same plain
 * per-counterparty grouping.
 *
 * `summarizePairCredits` already groups by `(counterparty, currency, direction)`
 * and orders the result; this turns each `Prisma.Decimal` into a plain number so
 * the data can cross the Server→Client boundary, then indexes it by counterparty
 * for the row being rendered. The order inside a pair stays deterministic:
 * currency, then the viewer's own credit before the counterparty's, then amount.
 */
export type PairCreditLine = {
  currency: string;
  /** Major units; safe to serialise. */
  amount: number;
  /** true when the viewer holds the credit (they overpaid); false when the counterparty does. */
  inViewersFavor: boolean;
};

export type PairCreditGroups = Record<string, PairCreditLine[]>;

export function groupPairCredits(credits: PairCredit[]): PairCreditGroups {
  const groups: PairCreditGroups = {};

  for (const credit of [...credits].sort(compareCredits)) {
    (groups[credit.counterpartyId] ??= []).push({
      currency: credit.currency,
      amount: Number(credit.amount),
      inViewersFavor: credit.inViewersFavor,
    });
  }

  return groups;
}

function compareCredits(a: PairCredit, b: PairCredit): number {
  return (
    a.counterpartyId.localeCompare(b.counterpartyId) ||
    a.currency.localeCompare(b.currency) ||
    Number(b.inViewersFavor) - Number(a.inViewersFavor) ||
    Number(a.amount) - Number(b.amount)
  );
}
