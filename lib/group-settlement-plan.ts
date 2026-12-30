import {
  buildGroupLedger,
  type GroupLedgerExpense,
  type GroupLedgerPayment,
  type GroupSettlementPlanRow,
} from './group-ledger';

/**
 * Compatibility wrapper around the simplified group ledger. New code should use
 * `buildGroupLedger` from `./group-ledger` to also get positions and rates.
 */

export type {
  GroupLedger,
  GroupLedgerExpense,
  GroupLedgerPayment,
  GroupSettlementPlanRow,
} from './group-ledger';

export type GroupPlanExpense = GroupLedgerExpense;

export function buildGroupSettlementPlan(
  expenses: readonly GroupLedgerExpense[],
  names: ReadonlyMap<string, string>,
  payments: readonly GroupLedgerPayment[] = [],
): GroupSettlementPlanRow[] {
  return buildGroupLedger({ expenses, payments, names }).plan;
}
