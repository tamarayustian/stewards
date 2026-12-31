import { convertCentsToTarget, type GroupCurrencyRate } from './group-currency';
import {
  addGroupPosition,
  buildGroupLedger,
  simplifyGroupPositions,
  type GroupLedgerExpense,
  type GroupLedgerPayment,
  type GroupSettlementPlanRow,
} from './group-ledger';
import { toCents } from './settlements';

/**
 * Canonical converted settlement plan for a group.
 *
 * Native obligations are simplified per currency from active expenses only,
 * then each native row is converted into the group's shared currency (exact
 * half-up cents). Shared-currency group payments are applied to those member
 * positions and the result is simplified the same deterministic way as the
 * native ledger. Any missing rate or any active payment in another currency
 * makes the converted view unavailable: never a partial or fake 1:1 plan.
 */

export type GroupConvertedPlanOk = {
  ok: true;
  plan: GroupSettlementPlanRow[];
  nativePlan: GroupSettlementPlanRow[];
  /** currency -> userId -> net cents, after shared-currency payments. */
  positions: Map<string, Map<string, number>>;
  isIdentity: boolean;
};

export type GroupConvertedPlanUnavailable = {
  ok: false;
  reason: 'missing-rates' | 'non-shared-payments';
  missingCurrencies: string[];
  nonSharedPaymentCurrencies: string[];
  nativePlan: GroupSettlementPlanRow[];
  positions: null;
  isIdentity: boolean;
};

export type GroupConvertedPlan = GroupConvertedPlanOk | GroupConvertedPlanUnavailable;

export type GroupConvertedPlanInput = {
  expenses: readonly GroupLedgerExpense[];
  payments?: readonly GroupLedgerPayment[];
  names: ReadonlyMap<string, string>;
  sharedCurrency: string;
  rates: ReadonlyMap<string, GroupCurrencyRate | null>;
};

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function buildGroupConvertedPlan(input: GroupConvertedPlanInput): GroupConvertedPlan {
  const payments = input.payments ?? [];
  const legacyPayments = payments.filter((payment) => payment.currency !== input.sharedCurrency);
  const nativePlan = buildGroupLedger({
    expenses: input.expenses,
    payments: legacyPayments,
    names: input.names,
  }).plan;

  const isIdentity =
    input.expenses.every((expense) => expense.currency === input.sharedCurrency) &&
    payments.every((payment) => payment.currency === input.sharedCurrency);

  const nonSharedPaymentCurrencies = [
    ...new Set(legacyPayments.map((payment) => payment.currency)),
  ].sort(compareText);

  if (nonSharedPaymentCurrencies.length > 0) {
    return {
      ok: false,
      reason: 'non-shared-payments',
      missingCurrencies: [],
      nonSharedPaymentCurrencies,
      nativePlan,
      positions: null,
      isIdentity: false,
    };
  }

  const missing = new Set<string>();
  const convertedCentsByRow: number[] = [];
  for (const row of nativePlan) {
    if (row.currency === input.sharedCurrency) {
      convertedCentsByRow.push(row.amountCents);
      continue;
    }
    const converted = convertCentsToTarget(
      row.amountCents,
      row.currency,
      input.sharedCurrency,
      input.rates.get(row.currency),
    );
    if (converted === null) missing.add(row.currency);
    else convertedCentsByRow.push(converted);
  }

  if (missing.size > 0) {
    return {
      ok: false,
      reason: 'missing-rates',
      missingCurrencies: [...missing].sort(compareText),
      nonSharedPaymentCurrencies: [],
      nativePlan,
      positions: null,
      isIdentity: false,
    };
  }

  const rawPositions = new Map<string, Map<string, number>>();
  rawPositions.set(input.sharedCurrency, new Map());

  nativePlan.forEach((row, index) => {
    const cents = convertedCentsByRow[index];
    if (cents === undefined || cents === 0) return;
    addGroupPosition(rawPositions, input.sharedCurrency, row.debtorId, -cents);
    addGroupPosition(rawPositions, input.sharedCurrency, row.creditorId, cents);
  });

  for (const payment of payments) {
    if (payment.fromUserId === payment.toUserId) continue;
    const cents = toCents(payment.amount);
    if (cents === 0) continue;
    addGroupPosition(rawPositions, input.sharedCurrency, payment.fromUserId, cents);
    addGroupPosition(rawPositions, input.sharedCurrency, payment.toUserId, -cents);
  }

  const ledger = simplifyGroupPositions(rawPositions, input.names);

  return {
    ok: true,
    plan: ledger.plan,
    nativePlan,
    positions: ledger.positions,
    isIdentity,
  };
}
