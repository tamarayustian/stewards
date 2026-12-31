import type { Direction } from '@/lib/balance-math';
import { type Currency } from '@/lib/currencies';
import type { Prisma } from '@/lib/generated/prisma/client';
import { Prisma as PrismaValue } from '@/lib/generated/prisma/browser';
import { outstandingDecimal } from '@/lib/outstanding';

/**
 * The person ledger's read model: every live expense between two people, plus
 * the unapplied credit their payments left behind, ordered the way the ledger
 * explains itself.
 *
 * Balances are pure functions of the current split projections, never a second
 * running total stored anywhere:
 * - Each expense row contributes its **outstanding** share (positive when the
 *   counterparty owes the viewer, negative the other way), so a closed share
 *   contributes zero and a part-paid share contributes its remainder.
 * - `settledTogether` sums the **cleared** projection, which is what the pair
 *   has actually paid off between them.
 * - Credit is money handed over that no share is waiting for. It is a row of
 *   its own and never changes the running balance, matching how the rest of the
 *   app treats credit.
 *
 * The columns are displayed newest-first, but the cumulative balance is
 * computed oldest-first because payments clear the oldest share first. Reading
 * the column from the bottom up shows the debt growing toward today.
 */
export interface PersonLedgerExpense {
  splitId: string;
  expenseId: string;
  /** The expense day the ledger sorts by (`occurredAt ?? createdAt`). */
  date: Date;
  /** Entry-order tie-break within a day; mirrors settlement ordering. */
  createdAt: Date;
  note: string | null;
  /** The expense total, in `currency`. */
  total: Prisma.Decimal;
  currency: string;
  /** The original share the debtor owed on this expense. */
  share: Prisma.Decimal;
  /** The projection of what has been cleared on this share. */
  cleared: Prisma.Decimal;
  /** Snapshot conversion to the viewer's home currency (1 when it is the same); null if unavailable. */
  rate: number | null;
  direction: Direction;
}

export interface PersonLedgerCredit {
  counterpartyId: string;
  currency: string;
  inViewersFavor: boolean;
  amount: Prisma.Decimal;
  latestAt: Date;
}

export interface PersonLedgerExpenseRow {
  kind: 'expense';
  id: string;
  expenseId: string;
  date: Date;
  /** Entry-order tie-break, used only to order same-day rows. */
  createdAt: Date;
  note: string | null;
  total: Prisma.Decimal;
  currency: string;
  /** Outstanding share when open, original share when closed. */
  amount: Prisma.Decimal;
  direction: Direction;
  open: boolean;
  /** Signed position after this expense, in the viewer's home currency. */
  balance: Prisma.Decimal;
}

export interface PersonLedgerCreditRow {
  kind: 'credit';
  id: string;
  date: Date;
  /** The latest transfer behind the credit, used as the ordering key. */
  createdAt: Date;
  currency: string;
  amount: Prisma.Decimal;
  inViewersFavor: boolean;
}

export type PersonLedgerRow = PersonLedgerExpenseRow | PersonLedgerCreditRow;

export interface PersonLedger {
  viewerCurrency: Currency;
  /** Newest first: live expense shares plus any unapplied credit. */
  openRows: PersonLedgerRow[];
  /** Newest first: fully cleared expenses, shown read-only below the divider. */
  closedRows: PersonLedgerExpenseRow[];
  /** Lifetime cleared amount, in the viewer's home currency. */
  settledTogether: Prisma.Decimal;
  /** The live pair position, the same value the summary strip shows. */
  currentBalance: Prisma.Decimal;
  firstDate: Date | null;
  lastDate: Date | null;
  /** True when a row had no usable rate and is excluded from converted totals. */
  conversionUnavailable: boolean;
}

function byEntryOrder(a: PersonLedgerExpense, b: PersonLedgerExpense): number {
  return (
    a.date.getTime() - b.date.getTime() ||
    a.createdAt.getTime() - b.createdAt.getTime() ||
    a.splitId.localeCompare(b.splitId)
  );
}

function byNewestFirst(a: PersonLedgerRow, b: PersonLedgerRow): number {
  return (
    b.date.getTime() - a.date.getTime() ||
    b.createdAt.getTime() - a.createdAt.getTime() ||
    a.kind.localeCompare(b.kind) ||
    a.id.localeCompare(b.id)
  );
}

export function buildPersonLedger(
  expenses: PersonLedgerExpense[],
  credits: PersonLedgerCredit[],
  viewerCurrency: Currency,
): PersonLedger {
  const zero = new PrismaValue.Decimal(0);
  const ordered = [...expenses].sort(byEntryOrder);

  let running = zero;
  let settledTogether = zero;
  let conversionUnavailable = false;
  const expenseRows = ordered.map<PersonLedgerExpenseRow>((entry) => {
    const outstanding = outstandingDecimal(entry.share, entry.cleared);
    const cleared = entry.share.minus(outstanding);
    if (entry.rate === null) {
      conversionUnavailable = true;
    } else {
      settledTogether = settledTogether.plus(cleared.mul(entry.rate));
      const converted = outstanding.mul(entry.rate);
      running =
        entry.direction === 'theyOweMe' ? running.plus(converted) : running.minus(converted);
    }
    const open = !outstanding.isZero();

    return {
      kind: 'expense',
      id: entry.splitId,
      expenseId: entry.expenseId,
      date: entry.date,
      createdAt: entry.createdAt,
      note: entry.note,
      total: entry.total,
      currency: entry.currency,
      amount: open ? outstanding : entry.share,
      direction: entry.direction,
      open,
      balance: running,
    };
  });

  const creditRows = credits.map<PersonLedgerCreditRow>((credit) => ({
    kind: 'credit',
    id: `credit:${credit.counterpartyId}:${credit.currency}:${credit.inViewersFavor ? 'me' : 'them'}`,
    date: credit.latestAt,
    createdAt: credit.latestAt,
    currency: credit.currency,
    amount: credit.amount,
    inViewersFavor: credit.inViewersFavor,
  }));

  const openRows: PersonLedgerRow[] = [
    ...expenseRows.filter((row) => row.open),
    ...creditRows,
  ].sort(byNewestFirst);

  const closedRows = expenseRows.filter((row) => !row.open).sort(byNewestFirst);

  const dates = [...expenseRows, ...creditRows].map((row) => row.date.getTime());
  const firstDate = dates.length ? new Date(Math.min(...dates)) : null;
  const lastDate = dates.length ? new Date(Math.max(...dates)) : null;

  return {
    viewerCurrency,
    openRows,
    closedRows,
    settledTogether,
    currentBalance: running,
    firstDate,
    lastDate,
    conversionUnavailable,
  };
}
