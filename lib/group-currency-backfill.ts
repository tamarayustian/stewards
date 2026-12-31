import { validateCurrency } from '@/lib/currencies';

/**
 * Backfill decisions for `Group.sharedCurrency` and `Expense.rateToCurrency`,
 * kept pure so the script's fallback, filtering and idempotency are testable
 * without a database.
 */

export type GroupCurrencyBackfillMember = {
  userId: string;
  role: string;
  joinedAt: Date;
  user: { currency: string };
};

export type GroupCurrencyBackfillGroup = {
  id: string;
  sharedCurrency: string;
  members: GroupCurrencyBackfillMember[];
};

export type GroupCurrencyBackfillExpense = {
  id: string;
  rate: string | null;
  rateToCurrency: string | null;
  /** The payer is the closest available proxy for the creator's home currency. */
  paidBy: { currency: string };
};

export type GroupSharedCurrencyUpdate = { groupId: string; currency: string };
export type ExpenseRateTargetUpdate = { expenseId: string; currency: string };

export function fallbackHomeCurrency(currency: string | null | undefined): string {
  return (currency && validateCurrency(currency)) || 'HKD';
}

function ownerCurrency(group: GroupCurrencyBackfillGroup): string {
  const owner = group.members
    .filter((member) => member.role === 'owner')
    .sort((a, b) => {
      const joined = a.joinedAt.getTime() - b.joinedAt.getTime();
      if (joined !== 0) return joined;
      return a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0;
    })[0];
  return fallbackHomeCurrency(owner?.user.currency);
}

export function planGroupCurrencyBackfill(
  groups: readonly GroupCurrencyBackfillGroup[],
): GroupSharedCurrencyUpdate[] {
  const updates: GroupSharedCurrencyUpdate[] = [];
  for (const group of groups) {
    const currency = ownerCurrency(group);
    if (group.sharedCurrency !== currency) {
      updates.push({ groupId: group.id, currency });
    }
  }
  return updates;
}

export function planExpenseRateTargetBackfill(
  expenses: readonly GroupCurrencyBackfillExpense[],
): ExpenseRateTargetUpdate[] {
  const updates: ExpenseRateTargetUpdate[] = [];
  for (const expense of expenses) {
    if (expense.rate === null || expense.rateToCurrency !== null) continue;
    updates.push({
      expenseId: expense.id,
      currency: fallbackHomeCurrency(expense.paidBy.currency),
    });
  }
  return updates;
}

export interface GroupCurrencyBackfillStore {
  listGroups(): Promise<GroupCurrencyBackfillGroup[]>;
  listExpenseRates(): Promise<GroupCurrencyBackfillExpense[]>;
  applyGroupUpdates(updates: readonly GroupSharedCurrencyUpdate[]): Promise<void>;
  applyExpenseUpdates(updates: readonly ExpenseRateTargetUpdate[]): Promise<void>;
}

export type GroupCurrencyBackfillResult = {
  groups: number;
  expenses: number;
};

const BATCH_SIZE = 100;

async function runBatches<T>(
  items: readonly T[],
  apply: (batch: readonly T[]) => Promise<void>,
): Promise<void> {
  for (let start = 0; start < items.length; start += BATCH_SIZE) {
    await apply(items.slice(start, start + BATCH_SIZE));
  }
}

export async function runGroupCurrencyBackfill(
  store: GroupCurrencyBackfillStore,
  options: { dryRun: boolean; log?: (line: string) => void },
): Promise<GroupCurrencyBackfillResult> {
  const { dryRun } = options;
  const log = options.log ?? console.log;

  const [groups, expenses] = await Promise.all([store.listGroups(), store.listExpenseRates()]);
  const groupUpdates = planGroupCurrencyBackfill(groups);
  const expenseUpdates = planExpenseRateTargetBackfill(expenses);

  if (dryRun) log('Dry run — no rows will be written.');
  log(`Found ${groupUpdates.length} group(s) whose shared currency will change.`);
  log(`Found ${expenseUpdates.length} expense rate row(s) without a target currency.`);

  for (const update of groupUpdates) {
    log(
      `${dryRun ? 'Would set' : 'Setting'} group ${update.groupId} sharedCurrency -> ${update.currency}.`,
    );
  }
  for (const update of expenseUpdates) {
    log(
      `${dryRun ? 'Would set' : 'Setting'} expense ${update.expenseId} rateToCurrency -> ${update.currency}.`,
    );
  }

  if (!dryRun) {
    await runBatches(groupUpdates, (batch) => store.applyGroupUpdates(batch));
    await runBatches(expenseUpdates, (batch) => store.applyExpenseUpdates(batch));
  }

  log(
    `${dryRun ? 'Would update' : 'Updated'} ${groupUpdates.length} group(s) and ${expenseUpdates.length} expense rate row(s).`,
  );

  return { groups: groupUpdates.length, expenses: expenseUpdates.length };
}
