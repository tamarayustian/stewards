import { describe, expect, it } from 'vitest';

import type { Direction } from '@/lib/balance-math';
import { Prisma } from '@/lib/generated/prisma/client';
import {
  buildPersonLedger,
  type PersonLedgerCredit,
  type PersonLedgerExpense,
} from './person-ledger';

const dec = (value: string) => new Prisma.Decimal(value);

function expense(
  partial: Partial<PersonLedgerExpense> & Pick<PersonLedgerExpense, 'share'>,
): PersonLedgerExpense {
  return {
    splitId: 's1',
    expenseId: 'e1',
    date: new Date('2026-11-01T00:00:00Z'),
    createdAt: new Date('2026-11-01T00:00:00Z'),
    note: 'Dinner',
    total: partial.share,
    currency: 'HKD',
    cleared: dec('0'),
    rate: 1,
    direction: 'theyOweMe' as Direction,
    ...partial,
  };
}

function credit(partial: Partial<PersonLedgerCredit> = {}): PersonLedgerCredit {
  return {
    counterpartyId: 'alex',
    currency: 'HKD',
    inViewersFavor: false,
    amount: dec('25.00'),
    latestAt: new Date('2026-11-05T00:00:00Z'),
    ...partial,
  };
}

describe('buildPersonLedger', () => {
  it('computes the running balance oldest-first, signed by direction', () => {
    const ledger = buildPersonLedger(
      [
        expense({
          splitId: 's1',
          date: new Date('2026-11-01T00:00:00Z'),
          share: dec('100.00'),
        }),
        expense({
          splitId: 's2',
          date: new Date('2026-11-02T00:00:00Z'),
          share: dec('30.00'),
          direction: 'iOweThem',
        }),
      ],
      [],
      'HKD',
    );

    const byId = new Map(ledger.openRows.map((row) => [row.id, row]));
    const s1 = byId.get('s1');
    const s2 = byId.get('s2');
    expect(s1).toMatchObject({ kind: 'expense', open: true });
    expect(s1?.kind === 'expense' && s1.balance.toFixed(2)).toBe('100.00');
    expect(s2?.kind === 'expense' && s2.balance.toFixed(2)).toBe('70.00');
    expect(ledger.currentBalance.toFixed(2)).toBe('70.00');
  });

  it('lists open rows newest first and closed rows separately', () => {
    const ledger = buildPersonLedger(
      [
        expense({
          splitId: 'old',
          date: new Date('2026-11-01T00:00:00Z'),
          share: dec('100.00'),
          cleared: dec('100.00'),
        }),
        expense({
          splitId: 'mid',
          date: new Date('2026-11-02T00:00:00Z'),
          share: dec('60.00'),
          cleared: dec('20.00'),
        }),
        expense({
          splitId: 'new',
          date: new Date('2026-11-03T00:00:00Z'),
          share: dec('10.00'),
          direction: 'iOweThem',
        }),
      ],
      [],
      'HKD',
    );

    expect(ledger.openRows.map((row) => row.id)).toEqual(['new', 'mid']);
    expect(ledger.closedRows.map((row) => row.id)).toEqual(['old']);
    const mid = ledger.openRows[1];
    expect(mid.kind).toBe('expense');
    expect(mid.kind === 'expense' && mid.amount.toFixed(2)).toBe('40.00');

    // A closed share contributes nothing to the position after it.
    expect(ledger.closedRows[0].balance.toFixed(2)).toBe('0.00');
    expect(ledger.openRows[0].kind === 'expense' && ledger.openRows[0].balance.toFixed(2)).toBe(
      '30.00',
    );
    expect(ledger.currentBalance.toFixed(2)).toBe('30.00');
  });

  it('uses the original share for a closed row and the outstanding share for an open row', () => {
    const ledger = buildPersonLedger(
      [
        expense({ splitId: 'closed', share: dec('80.00'), cleared: dec('80.00') }),
        expense({
          splitId: 'part',
          share: dec('80.00'),
          cleared: dec('30.00'),
        }),
      ],
      [],
      'HKD',
    );

    expect(ledger.closedRows[0].open).toBe(false);
    expect(ledger.closedRows[0].amount.toFixed(2)).toBe('80.00');
    expect(ledger.openRows[0].kind).toBe('expense');
    expect(ledger.openRows[0].kind === 'expense' && ledger.openRows[0].amount.toFixed(2)).toBe(
      '50.00',
    );
  });

  it('adds cleared amounts across open and closed rows as the settled total', () => {
    const ledger = buildPersonLedger(
      [
        expense({ splitId: 'closed', share: dec('80.00'), cleared: dec('80.00') }),
        expense({ splitId: 'part', share: dec('80.00'), cleared: dec('30.00') }),
        expense({ splitId: 'open', share: dec('40.00') }),
      ],
      [],
      'HKD',
    );

    expect(ledger.settledTogether.toFixed(2)).toBe('110.00');
  });

  it('converts shares and cleared amounts to the viewer currency', () => {
    const ledger = buildPersonLedger(
      [
        expense({
          splitId: 'closed',
          share: dec('100.00'),
          cleared: dec('100.00'),
          currency: 'USD',
          rate: 7.8,
        }),
        expense({
          splitId: 'open',
          share: dec('10.00'),
          currency: 'USD',
          rate: 7.8,
        }),
      ],
      [],
      'HKD',
    );

    expect(ledger.settledTogether.toFixed(2)).toBe('780.00');
    expect(ledger.openRows[0].kind === 'expense' && ledger.openRows[0].balance.toFixed(2)).toBe(
      '78.00',
    );
    expect(ledger.openRows[0].kind === 'expense' && ledger.openRows[0].amount.toFixed(2)).toBe(
      '10.00',
    );
  });

  it('renders a credit as its own open row without changing the running balance', () => {
    const ledger = buildPersonLedger(
      [
        expense({
          splitId: 's1',
          date: new Date('2026-11-01T00:00:00Z'),
          share: dec('100.00'),
        }),
      ],
      [credit({ amount: dec('25.00'), latestAt: new Date('2026-11-05T00:00:00Z') })],
      'HKD',
    );

    expect(ledger.openRows.map((row) => row.kind)).toEqual(['credit', 'expense']);
    const [row] = ledger.openRows;
    expect(row.kind).toBe('credit');
    expect(row.kind === 'credit' && row.amount.toFixed(2)).toBe('25.00');
    expect(row.kind === 'credit' && row.inViewersFavor).toBe(false);
    expect(row.date).toEqual(new Date('2026-11-05T00:00:00Z'));
    expect(ledger.currentBalance.toFixed(2)).toBe('100.00');
    expect(ledger.settledTogether.toFixed(2)).toBe('0.00');
  });

  it('reports the earliest and latest entry dates including credits', () => {
    const ledger = buildPersonLedger(
      [
        expense({
          splitId: 's1',
          date: new Date('2026-11-02T00:00:00Z'),
          share: dec('10.00'),
        }),
      ],
      [credit({ latestAt: new Date('2026-11-09T00:00:00Z') })],
      'HKD',
    );

    expect(ledger.firstDate).toEqual(new Date('2026-11-02T00:00:00Z'));
    expect(ledger.lastDate).toEqual(new Date('2026-11-09T00:00:00Z'));
  });

  it('breaks same-day ties by creation time, then id', () => {
    const day = new Date('2026-11-02T00:00:00Z');
    const ledger = buildPersonLedger(
      [
        expense({
          splitId: 'b',
          date: day,
          createdAt: new Date('2026-11-02T10:00:00Z'),
          share: dec('10.00'),
        }),
        expense({
          splitId: 'a',
          date: day,
          createdAt: new Date('2026-11-02T09:00:00Z'),
          share: dec('20.00'),
        }),
      ],
      [],
      'HKD',
    );

    expect(ledger.openRows.map((row) => row.id)).toEqual(['b', 'a']);
    expect(ledger.openRows[0].kind === 'expense' && ledger.openRows[0].balance.toFixed(2)).toBe(
      '30.00',
    );
    expect(ledger.openRows[1].kind === 'expense' && ledger.openRows[1].balance.toFixed(2)).toBe(
      '20.00',
    );
  });

  it('returns an empty ledger when the pair has nothing live', () => {
    const ledger = buildPersonLedger([], [], 'HKD');
    expect(ledger.openRows).toEqual([]);
    expect(ledger.closedRows).toEqual([]);
    expect(ledger.currentBalance.isZero()).toBe(true);
    expect(ledger.settledTogether.isZero()).toBe(true);
    expect(ledger.firstDate).toBeNull();
    expect(ledger.lastDate).toBeNull();
  });
});
