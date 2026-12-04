import {
  buildPairDetail,
  computePairSummaries,
  type Counterparty,
  type Direction,
  type PairDetail,
  type PairSummary,
  type ShareRow,
} from '@/lib/balance-math';
import { type Currency } from '@/lib/currencies';
import db from '@/lib/db';
import { Prisma } from '@/lib/generated/prisma/client';
import {
  hasOutstandingShare,
  outstandingDecimal,
  summarizePairCredits,
  type PairCredit,
} from '@/lib/outstanding';
import {
  buildPersonLedger,
  type PersonLedger,
  type PersonLedgerExpense,
} from '@/lib/person-ledger';

export type { PairCredit };

const activeExpenseWhere = {
  deletedAt: null,
  OR: [{ groupId: null }, { group: { deletedAt: null } }],
} satisfies Prisma.ExpenseWhereInput;

const owedToMeSelect = {
  id: true,
  amount: true,
  settledAmount: true,
  userId: true,
  expense: {
    select: {
      id: true,
      createdAt: true,
      occurredAt: true,
      note: true,
      amount: true,
      currency: true,
      rate: true,
    },
  },
  user: { select: { name: true, phone: true, isRegistered: true } },
} satisfies Prisma.ExpenseSplitSelect;

const iOweSelect = {
  id: true,
  amount: true,
  settledAmount: true,
  expense: {
    select: {
      id: true,
      createdAt: true,
      occurredAt: true,
      note: true,
      amount: true,
      currency: true,
      rate: true,
      paidById: true,
      paidBy: { select: { name: true, phone: true, isRegistered: true } },
    },
  },
} satisfies Prisma.ExpenseSplitSelect;

type OwedToMeSplit = Prisma.ExpenseSplitGetPayload<{ select: typeof owedToMeSelect }>;
type IOweSplit = Prisma.ExpenseSplitGetPayload<{ select: typeof iOweSelect }>;
type ReminderWithSender = Prisma.ReminderGetPayload<{
  include: { from: { select: { name: true } } };
}>;

function toOwedToMeRow(split: OwedToMeSplit, viewerCurrency: Currency): ShareRow {
  const rate = split.expense.currency === viewerCurrency ? 1 : Number(split.expense.rate ?? '1');
  // A share's money is what is still owed on it, not the original split: a
  // part-paid share keeps showing, with the reduced amount.
  const outstanding = outstandingDecimal(split.amount, split.settledAmount);
  return {
    splitId: split.id,
    expenseId: split.expense.id,
    date: split.expense.occurredAt ?? split.expense.createdAt,
    note: split.expense.note,
    amount: split.expense.amount,
    currency: split.expense.currency,
    splitAmount: outstanding,
    convertedAmount: outstanding.mul(rate),
    party: {
      id: split.userId,
      name: split.user.name,
      phone: split.user.phone,
      isRegistered: split.user.isRegistered,
    },
  };
}

function toIOweRow(split: IOweSplit, viewerCurrency: Currency): ShareRow {
  const rate = split.expense.currency === viewerCurrency ? 1 : Number(split.expense.rate ?? '1');
  const outstanding = outstandingDecimal(split.amount, split.settledAmount);
  return {
    splitId: split.id,
    expenseId: split.expense.id,
    date: split.expense.occurredAt ?? split.expense.createdAt,
    note: split.expense.note,
    amount: split.expense.amount,
    currency: split.expense.currency,
    splitAmount: outstanding,
    convertedAmount: outstanding.mul(rate),
    party: {
      id: split.expense.paidById,
      name: split.expense.paidBy.name,
      phone: split.expense.paidBy.phone,
      isRegistered: split.expense.paidBy.isRegistered,
    },
  };
}

interface PairRows {
  viewerCurrency: Currency;
  owedToMeRows: ShareRow[];
  iOweRows: ShareRow[];
}

// Three queries in one round trip: the viewer's home currency plus every
// unsettled split in both directions.
async function loadPairRows(userId: string): Promise<PairRows> {
  const [viewer, owedToMe, iOwe] = await Promise.all([
    db.user.findUnique({ where: { id: userId }, select: { currency: true } }),
    db.expenseSplit.findMany({
      where: {
        settledAt: null,
        userId: { not: userId },
        expense: { ...activeExpenseWhere, paidById: userId },
      },
      select: owedToMeSelect,
    }),
    db.expenseSplit.findMany({
      where: {
        settledAt: null,
        userId,
        expense: { ...activeExpenseWhere, paidById: { not: userId } },
      },
      select: iOweSelect,
    }),
  ]);

  const viewerCurrency = (viewer?.currency ?? 'HKD') as Currency;
  return {
    viewerCurrency,
    // A zero-outstanding row is not a balance: the share is closed even if a
    // later rebuild has not cleared its `settledAt` yet.
    owedToMeRows: owedToMe
      .filter((split) => hasOutstandingShare(split.amount, split.settledAmount))
      .map((split) => toOwedToMeRow(split, viewerCurrency)),
    iOweRows: iOwe
      .filter((split) => hasOutstandingShare(split.amount, split.settledAmount))
      .map((split) => toIOweRow(split, viewerCurrency)),
  };
}

function summarize(owedToMeRows: ShareRow[], iOweRows: ShareRow[]): PairSummary[] {
  return computePairSummaries(owedToMeRows, iOweRows)
    .filter((pair) => !pair.net.isZero())
    .sort((a, b) => Math.abs(b.net.toNumber()) - Math.abs(a.net.toNumber()));
}

export async function getPairBalances(userId: string): Promise<PairSummary[]> {
  const { owedToMeRows, iOweRows } = await loadPairRows(userId);
  return summarize(owedToMeRows, iOweRows);
}

// Credit can outlive the last open share: a settled expense is edited down or
// removed, or a settled group is deleted, and the payment keeps an unapplied
// remainder. Those pairs have a zero net, so the balance query drops them.
// Rebuild a zero-net summary from the credit counterparties (excluding anyone
// already listed) so the UI can keep the settled account visible.
export async function getCreditOnlyPairs(
  pairs: PairSummary[],
  credits: PairCredit[],
): Promise<PairSummary[]> {
  const listed = new Set(pairs.map((pair) => pair.counterparty.id));
  const ids = [...new Set(credits.map((credit) => credit.counterpartyId))].filter(
    (id) => !listed.has(id),
  );
  if (ids.length === 0) return [];

  const users = await db.user.findMany({
    where: { id: { in: ids }, deletedAt: null },
    select: { id: true, name: true, phone: true, isRegistered: true },
  });

  return users
    .map((counterparty) => {
      const zero = new Prisma.Decimal(0);
      return {
        counterparty,
        amountOwedToMe: zero,
        amountIOwe: zero,
        net: zero,
        unsettledCount: 0,
        iOweCount: 0,
      };
    })
    .sort((a, b) => a.counterparty.name.localeCompare(b.counterparty.name));
}

function remindersFor(userId: string) {
  return db.reminder.findMany({
    where: { toId: userId },
    orderBy: { createdAt: 'desc' },
    include: { from: { select: { name: true } } },
  });
}

const pairCreditSelect = {
  fromUserId: true,
  toUserId: true,
  currency: true,
  amount: true,
  occurredAt: true,
  allocations: { select: { amount: true } },
} satisfies Prisma.SettlementSelect;

// Credit is `payment.amount - SUM(allocations)`: money already handed over that
// no split is waiting for. It is shown beside a pair, never netted into a
// balance and never stored in its own table.
//
// Pass `otherUserId` to scope the read to one pair for the person ledger; omit
// it to read every settlement the viewer is party to. Pair the result with
// `summarizePairCredits` from `lib/outstanding`.
export function loadPairCredits(userId: string, otherUserId?: string) {
  return db.settlement.findMany({
    where: {
      deletedAt: null,
      OR: otherUserId
        ? [
            { fromUserId: userId, toUserId: otherUserId },
            { fromUserId: otherUserId, toUserId: userId },
          ]
        : [{ fromUserId: userId }, { toUserId: userId }],
    },
    select: pairCreditSelect,
  });
}

function groupByParty(rows: ShareRow[]): Map<string, ShareRow[]> {
  const byParty = new Map<string, ShareRow[]>();
  for (const row of rows) {
    const existing = byParty.get(row.party.id);
    if (existing) existing.push(row);
    else byParty.set(row.party.id, [row]);
  }
  return byParty;
}

function buildReminderRows(reminders: ReminderWithSender[], pairs: PairSummary[]): ReminderRow[] {
  const pairByFrom = new Map(pairs.map((p) => [p.counterparty.id, p]));
  return reminders.flatMap((reminder) => {
    const pair = pairByFrom.get(reminder.fromId);
    if (!pair || pair.amountIOwe.isZero()) return [];
    return [
      {
        id: reminder.id,
        fromId: reminder.fromId,
        fromName: reminder.from.name,
        createdAt: reminder.createdAt,
        readAt: reminder.readAt,
        amountOwed: pair.amountIOwe,
        iOweCount: pair.iOweCount,
      },
    ];
  });
}

export interface PairOverview {
  pairs: PairSummary[];
  details: Map<string, PairDetail>;
  reminders: ReminderRow[];
  viewerCurrency: Currency;
}

// Everything the "By Person" list needs: balances, per-pair detail for the
// WhatsApp draft, and reminders — three queries in a single round trip. Pair
// detail comes from the rows already loaded, so there is no per-person N+1.
//
// Pair credit is deliberately not loaded here (see `loadPairCredits`). It used
// to be, and every `/expenses` render paid for a full settlement+allocation read
// whose result no caller read.
export async function getPairOverview(userId: string): Promise<PairOverview> {
  const [{ viewerCurrency, owedToMeRows, iOweRows }, reminderRows] = await Promise.all([
    loadPairRows(userId),
    remindersFor(userId),
  ]);

  const pairs = summarize(owedToMeRows, iOweRows);
  const owedByParty = groupByParty(owedToMeRows);
  const iOweByParty = groupByParty(iOweRows);

  const details = new Map<string, PairDetail>();
  for (const pair of pairs) {
    const partyId = pair.counterparty.id;
    details.set(
      partyId,
      buildPairDetail(
        pair.counterparty,
        owedByParty.get(partyId) ?? [],
        iOweByParty.get(partyId) ?? [],
      ),
    );
  }

  return {
    pairs,
    details,
    reminders: buildReminderRows(reminderRows, pairs),
    viewerCurrency,
  };
}

const pairSplitSelect = {
  id: true,
  amount: true,
  settledAmount: true,
  expense: {
    select: {
      id: true,
      createdAt: true,
      occurredAt: true,
      note: true,
      amount: true,
      currency: true,
      rate: true,
    },
  },
} satisfies Prisma.ExpenseSplitSelect;

type PairSplit = Prisma.ExpenseSplitGetPayload<{ select: typeof pairSplitSelect }>;

// One split feeds two views: the open-share row the existing pair detail and
// WhatsApp draft already consume, and the ledger entry that also keeps the
// cleared projection and the original share for the running-balance column.
function toPairExpense(
  split: PairSplit,
  counterparty: Counterparty,
  viewerCurrency: Currency,
  direction: Direction,
): { ledger: PersonLedgerExpense; shareRow: ShareRow | null } {
  const rate = split.expense.currency === viewerCurrency ? 1 : Number(split.expense.rate ?? '1');
  const outstanding = outstandingDecimal(split.amount, split.settledAmount);
  const date = split.expense.occurredAt ?? split.expense.createdAt;

  const ledger: PersonLedgerExpense = {
    splitId: split.id,
    expenseId: split.expense.id,
    date,
    createdAt: split.expense.createdAt,
    note: split.expense.note,
    total: split.expense.amount,
    currency: split.expense.currency,
    share: split.amount,
    cleared: split.settledAmount,
    rate,
    direction,
  };

  if (!hasOutstandingShare(split.amount, split.settledAmount)) {
    return { ledger, shareRow: null };
  }

  return {
    ledger,
    shareRow: {
      splitId: split.id,
      expenseId: split.expense.id,
      date,
      note: split.expense.note,
      amount: split.expense.amount,
      currency: split.expense.currency,
      splitAmount: outstanding,
      convertedAmount: outstanding.mul(rate),
      party: counterparty,
    },
  };
}

export interface PersonPairDetail extends PairDetail {
  /** The live ledger: running balances, credits, closed rows, settled total. */
  ledger: PersonLedger;
}

export async function getPairDetail(
  userId: string,
  otherUserId: string,
): Promise<PersonPairDetail | null> {
  // All five reads are independent — keep them in one round trip instead of
  // serialising the viewer-currency lookup in front of the split queries.
  const [viewer, owedToMe, iOwe, counterpartyRow, settlements] = await Promise.all([
    db.user.findUnique({ where: { id: userId }, select: { currency: true } }),
    db.expenseSplit.findMany({
      where: {
        userId: otherUserId,
        expense: { ...activeExpenseWhere, paidById: userId },
      },
      select: pairSplitSelect,
    }),
    db.expenseSplit.findMany({
      where: {
        userId,
        expense: { ...activeExpenseWhere, paidById: otherUserId },
      },
      select: pairSplitSelect,
    }),
    db.user.findFirst({
      where: { id: otherUserId, deletedAt: null },
      select: { name: true, phone: true, isRegistered: true },
    }),
    loadPairCredits(userId, otherUserId),
  ]);

  const viewerCurrency = (viewer?.currency ?? 'HKD') as Currency;

  if (!counterpartyRow) return null;

  const counterparty: Counterparty = { id: otherUserId, ...counterpartyRow };

  const owedToMeRows: ShareRow[] = [];
  const iOweRows: ShareRow[] = [];
  const ledgerExpenses: PersonLedgerExpense[] = [];

  for (const split of owedToMe) {
    const { ledger, shareRow } = toPairExpense(split, counterparty, viewerCurrency, 'theyOweMe');
    ledgerExpenses.push(ledger);
    if (shareRow) owedToMeRows.push(shareRow);
  }
  for (const split of iOwe) {
    const { ledger, shareRow } = toPairExpense(split, counterparty, viewerCurrency, 'iOweThem');
    ledgerExpenses.push(ledger);
    if (shareRow) iOweRows.push(shareRow);
  }

  // Every share closed at zero leaves this pair with nothing to show, unless a
  // payment is still holding credit no share could absorb: that money must stay
  // visible instead of disappearing with the last open share.
  const credits = summarizePairCredits(userId, settlements);
  if (owedToMeRows.length === 0 && iOweRows.length === 0 && credits.length === 0) return null;

  const ledger = buildPersonLedger(ledgerExpenses, credits, viewerCurrency);

  return { ...buildPairDetail(counterparty, owedToMeRows, iOweRows), ledger };
}

export interface ReminderRow {
  id: string;
  fromId: string;
  fromName: string;
  createdAt: Date;
  readAt: Date | null;
  amountOwed: Prisma.Decimal;
  iOweCount: number;
}

export async function countUnreadReminders(userId: string): Promise<number> {
  // One query: unread reminders from a sender who still has an active expense
  // where the viewer owes a non-zero, unsettled share.
  return db.reminder.count({
    where: {
      toId: userId,
      readAt: null,
      from: {
        paidExpenses: {
          some: {
            ...activeExpenseWhere,
            splits: { some: { userId, settledAt: null, amount: { gt: 0 } } },
          },
        },
      },
    },
  });
}

export async function listReminders(userId: string): Promise<ReminderRow[]> {
  const [{ owedToMeRows, iOweRows }, reminders] = await Promise.all([
    loadPairRows(userId),
    remindersFor(userId),
  ]);
  return buildReminderRows(reminders, summarize(owedToMeRows, iOweRows));
}
