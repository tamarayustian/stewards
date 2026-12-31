import { describe, expect, it } from 'vitest';

import {
  BACKFILL_NOTE,
  allocationScopeViolations,
  allocationViolations,
  backfillBlockerMessage,
  backfillRequestId,
  groupSettlementViolations,
  groupSplitViolations,
  ledgerPairs,
  planBackfill,
  selfShareViolations,
  settlementViolations,
  splitViolations,
} from './ledger-maintenance';

const day = (n: number) => new Date(2026, 0, n);

function split(overrides: Partial<Parameters<typeof planBackfill>[0][number]> = {}) {
  return {
    id: 'split-1',
    debtorId: 'alex',
    creditorId: 'tam',
    amountCents: 1000,
    settledCents: 0,
    settledAt: day(2),
    currency: 'HKD',
    inactiveExpense: false,
    ...overrides,
  };
}

describe('backfillRequestId', () => {
  it('is deterministic per split', () => {
    expect(backfillRequestId('split-1')).toBe('backfill:split-1');
    expect(backfillRequestId('split-1')).toBe(backfillRequestId('split-1'));
  });

  it('is unique across splits', () => {
    expect(backfillRequestId('a')).not.toBe(backfillRequestId('b'));
  });
});

describe('BACKFILL_NOTE', () => {
  it('marks synthetic rows', () => {
    expect(BACKFILL_NOTE).toBe('Backfilled');
  });
});

describe('planBackfill', () => {
  it('plans one payment from the debtor to the payer for a legacy settled split', () => {
    const { candidates } = planBackfill([split()], new Set());

    expect(candidates).toEqual([
      {
        splitId: 'split-1',
        requestId: 'backfill:split-1',
        fromUserId: 'alex',
        toUserId: 'tam',
        amountCents: 1000,
        currency: 'HKD',
        occurredAt: day(2),
      },
    ]);
  });

  it('leaves an unsettled split alone', () => {
    const { candidates, skipped } = planBackfill([split({ settledAt: null })], new Set());

    expect(candidates).toEqual([]);
    expect(skipped).toEqual([{ splitId: 'split-1', reason: 'not-settled' }]);
  });

  it("leaves the payer's own zero share alone", () => {
    const { candidates, skipped } = planBackfill(
      [split({ debtorId: 'tam', amountCents: 0, settledCents: 0 })],
      new Set(),
    );

    expect(candidates).toEqual([]);
    expect(skipped).toEqual([{ splitId: 'split-1', reason: 'zero-amount' }]);
  });

  it('never creates a self-payment', () => {
    const { candidates, skipped } = planBackfill(
      [split({ debtorId: 'tam', creditorId: 'tam' })],
      new Set(),
    );

    expect(candidates).toEqual([]);
    expect(skipped).toEqual([{ splitId: 'split-1', reason: 'self-pair' }]);
  });

  it('skips a split whose settled amount is already projected', () => {
    const { candidates, skipped } = planBackfill([split({ settledCents: 1000 })], new Set());

    expect(candidates).toEqual([]);
    expect(skipped).toEqual([{ splitId: 'split-1', reason: 'already-projected' }]);
  });

  it('is idempotent: a split with a backfill row is skipped', () => {
    const { candidates, skipped } = planBackfill([split()], new Set(['backfill:split-1']));

    expect(candidates).toEqual([]);
    expect(skipped).toEqual([{ splitId: 'split-1', reason: 'already-backfilled' }]);
  });

  it('leaves a split on a deleted expense or group alone', () => {
    const { candidates, skipped } = planBackfill([split({ inactiveExpense: true })], new Set());

    expect(candidates).toEqual([]);
    expect(skipped).toEqual([{ splitId: 'split-1', reason: 'inactive-expense' }]);
  });

  it('skips a group expense split: group ledgers have no synthetic pair payments', () => {
    const { candidates, skipped } = planBackfill([split({ groupExpense: true })], new Set());

    expect(candidates).toEqual([]);
    expect(skipped).toEqual([{ splitId: 'split-1', reason: 'group-expense' }]);
  });

  it('orders candidates by settlement date, then split id', () => {
    const { candidates } = planBackfill(
      [
        split({ id: 'b', settledAt: day(3) }),
        split({ id: 'c', settledAt: day(1) }),
        split({ id: 'a', settledAt: day(3) }),
      ],
      new Set(),
    );

    expect(candidates.map((candidate) => candidate.splitId)).toEqual(['c', 'a', 'b']);
  });
});

describe('backfillBlockerMessage', () => {
  it('returns no blocker on a correctly backfilled database', () => {
    expect(backfillBlockerMessage([split({ settledAt: null })], new Set())).toBeNull();
    expect(backfillBlockerMessage([split({ settledCents: 1000 })], new Set())).toBeNull();
  });

  it('names the pending count and the command to run first', () => {
    const message = backfillBlockerMessage([split(), split({ id: 'split-2' })], new Set());

    expect(message).toContain('2 split(s)');
    expect(message).toContain('pnpm db:backfill');
  });

  it('does not block on a split a previous backfill already covered', () => {
    expect(backfillBlockerMessage([split()], new Set(['backfill:split-1']))).toBeNull();
  });
});

describe('ledgerPairs', () => {
  it('unions pairs implied by splits and payments, deduped unordered', () => {
    expect(
      ledgerPairs(
        [
          { debtorId: 'alex', creditorId: 'tam' },
          { debtorId: 'tam', creditorId: 'sam' },
        ],
        [{ fromId: 'sam', toId: 'tam' }],
      ),
    ).toEqual([
      ['alex', 'tam'],
      ['tam', 'sam'],
    ]);
  });

  it('drops self-pairs', () => {
    expect(ledgerPairs([{ debtorId: 'tam', creditorId: 'tam' }], [])).toEqual([]);
  });

  it('returns payments with no splits as a pair', () => {
    expect(ledgerPairs([], [{ fromId: 'alex', toId: 'tam' }])).toEqual([['alex', 'tam']]);
  });
});

describe('splitViolations', () => {
  it('accepts a fully settled split stamped with a date', () => {
    expect(
      splitViolations({ id: 's', amountCents: 1000, settledCents: 1000, settledAt: day(1) }),
    ).toEqual([]);
  });

  it('accepts an open split with no date', () => {
    expect(
      splitViolations({ id: 's', amountCents: 1000, settledCents: 0, settledAt: null }),
    ).toEqual([]);
  });

  it('accepts a partially settled split', () => {
    expect(
      splitViolations({ id: 's', amountCents: 1000, settledCents: 400, settledAt: null }),
    ).toEqual([]);
  });

  it('rejects cleared more than owed', () => {
    expect(
      splitViolations({ id: 's', amountCents: 1000, settledCents: 1001, settledAt: day(1) }),
    ).toEqual(['split s: settledAmount 1001 exceeds amount 1000']);
  });

  it('rejects a negative cleared amount', () => {
    expect(
      splitViolations({ id: 's', amountCents: 1000, settledCents: -1, settledAt: null }),
    ).toEqual(['split s: settledAmount -1 is negative']);
  });

  it('rejects a settled date while money is still owed', () => {
    expect(
      splitViolations({ id: 's', amountCents: 1000, settledCents: 400, settledAt: day(1) }),
    ).toEqual(['split s: settledAt is set but only 400 of 1000 is cleared']);
  });

  it('rejects a fully settled split with no date', () => {
    expect(
      splitViolations({ id: 's', amountCents: 1000, settledCents: 1000, settledAt: null }),
    ).toEqual(['split s: fully cleared but settledAt is null']);
  });

  it('tolerates either settledAt shape on a zero split', () => {
    expect(
      splitViolations({ id: 's', amountCents: 0, settledCents: 0, settledAt: day(1) }),
    ).toEqual([]);
    expect(splitViolations({ id: 's', amountCents: 0, settledCents: 0, settledAt: null })).toEqual(
      [],
    );
  });
});

describe('selfShareViolations', () => {
  function selfShare(
    amountCents: number,
    overrides: Partial<{
      settledCents: number;
      settledAt: Date | null;
      allocationCount: number;
    }> = {},
  ) {
    return {
      id: `self-${amountCents}`,
      amountCents,
      settledCents: 0,
      settledAt: null,
      allocationCount: 0,
      ...overrides,
    };
  }

  it.each([
    ['92.01', 9201],
    ['149.86', 14986],
    ['165.00', 16500],
    ['166.34', 16634],
  ])('accepts the clean production self-share of %s', (_label, amountCents) => {
    expect(selfShareViolations(selfShare(amountCents))).toEqual([]);
  });

  it('rejects a non-zero projection on a self-share', () => {
    expect(selfShareViolations(selfShare(16500, { settledCents: 1 }))).toEqual([
      'split self-16500: self-share settledAmount 1 must be 0',
    ]);
  });

  it('rejects a settled date on a non-zero self-share', () => {
    expect(selfShareViolations(selfShare(14986, { settledAt: day(1) }))).toEqual([
      'split self-14986: self-share settledAt must be null',
    ]);
  });

  it('tolerates a legacy settled date on a zero self-share', () => {
    expect(selfShareViolations(selfShare(0, { settledAt: day(1) }))).toEqual([]);
  });

  it('rejects allocations pointing at a self-share', () => {
    expect(selfShareViolations(selfShare(16634, { allocationCount: 2 }))).toEqual([
      'split self-16634: self-share holds 2 allocation(s)',
    ]);
  });

  it('rejects a self-share whose projection is dirty in every way at once', () => {
    expect(
      selfShareViolations(
        selfShare(9201, { settledCents: 9201, settledAt: day(1), allocationCount: 1 }),
      ),
    ).toEqual([
      'split self-9201: self-share settledAmount 9201 must be 0',
      'split self-9201: self-share settledAt must be null',
      'split self-9201: self-share holds 1 allocation(s)',
    ]);
  });
});

describe('settlementViolations', () => {
  it('accepts a payment with allocations within its amount', () => {
    expect(
      settlementViolations({
        id: 'p',
        amountCents: 1000,
        allocatedCents: 1000,
        deleted: false,
        allocationCount: 1,
      }),
    ).toEqual([]);
  });

  it('accepts an unallocated payment (credit)', () => {
    expect(
      settlementViolations({
        id: 'p',
        amountCents: 1000,
        allocatedCents: 0,
        deleted: false,
        allocationCount: 0,
      }),
    ).toEqual([]);
  });

  it('rejects allocations beyond the payment amount', () => {
    expect(
      settlementViolations({
        id: 'p',
        amountCents: 1000,
        allocatedCents: 1001,
        deleted: false,
        allocationCount: 2,
      }),
    ).toEqual(['settlement p: allocations 1001 exceed amount 1000']);
  });

  it('rejects a deleted payment that still holds allocations', () => {
    expect(
      settlementViolations({
        id: 'p',
        amountCents: 1000,
        allocatedCents: 1000,
        deleted: true,
        allocationCount: 1,
      }),
    ).toEqual(['settlement p: soft-deleted but still holds 1 allocation(s)']);
  });
});

describe('allocationViolations', () => {
  function allocation(overrides: Partial<Parameters<typeof allocationViolations>[1][number]> = {}) {
    return {
      settlementId: 'p',
      splitId: 's',
      amountCents: 1000,
      settlementCurrency: 'HKD',
      splitCurrency: 'HKD',
      deleted: false,
      ...overrides,
    };
  }

  it('accepts a split whose settled amount is exactly its allocations', () => {
    expect(allocationViolations([{ id: 's', settledCents: 1000 }], [allocation()])).toEqual([]);
  });

  it('accepts two payments summing to the settled amount', () => {
    expect(
      allocationViolations(
        [{ id: 's', settledCents: 1000 }],
        [allocation({ amountCents: 400 }), allocation({ settlementId: 'p2', amountCents: 600 })],
      ),
    ).toEqual([]);
  });

  it('accepts a split with no allocations when nothing is cleared', () => {
    expect(allocationViolations([{ id: 's', settledCents: 0 }], [])).toEqual([]);
  });

  it('rejects a settled amount with no allocation behind it', () => {
    expect(allocationViolations([{ id: 's', settledCents: 1000 }], [])).toEqual([
      'split s: settledAmount 1000 does not match allocation total 0',
    ]);
  });

  it('rejects allocations that do not add up to the settled amount', () => {
    expect(
      allocationViolations([{ id: 's', settledCents: 1000 }], [allocation({ amountCents: 900 })]),
    ).toEqual(['split s: settledAmount 1000 does not match allocation total 900']);
  });

  it('rejects an allocation that crosses currencies', () => {
    expect(
      allocationViolations(
        [{ id: 's', settledCents: 1000 }],
        [allocation({ settlementCurrency: 'USD' })],
      ),
    ).toEqual(['allocation p -> s: USD payment against a HKD split']);
  });

  it('rejects an allocation pointing at a split outside the pair', () => {
    expect(
      allocationViolations([{ id: 's', settledCents: 0 }], [allocation({ splitId: 'other' })]),
    ).toEqual(['allocation p -> other: split is not part of this pair']);
  });

  it('ignores allocations of a soft-deleted payment', () => {
    expect(
      allocationViolations(
        [{ id: 's', settledCents: 0 }],
        [allocation({ deleted: true, settlementCurrency: 'USD' })],
      ),
    ).toEqual([]);
  });
});

describe('groupSettlementViolations', () => {
  it('accepts a clean group payment', () => {
    expect(
      groupSettlementViolations({
        id: 'g1',
        groupId: 'group-1',
        pinnedSplitId: null,
        allocationCount: 0,
      }),
    ).toEqual([]);
  });

  it('flags a group payment that pins a split or holds allocations', () => {
    expect(
      groupSettlementViolations({
        id: 'g1',
        groupId: 'group-1',
        pinnedSplitId: 'split-1',
        allocationCount: 2,
      }),
    ).toEqual([
      'settlement g1: group payment must not pin a split',
      'settlement g1: group payment holds 2 allocation(s)',
    ]);
  });

  it('flags a group payment whose currency differs from the group shared currency', () => {
    expect(
      groupSettlementViolations({
        id: 'g1',
        groupId: 'group-1',
        pinnedSplitId: null,
        allocationCount: 0,
        currency: 'USD',
        sharedCurrency: 'HKD',
      }),
    ).toEqual(['settlement g1: group payment currency USD must match group shared currency HKD']);
    expect(
      groupSettlementViolations({
        id: 'g1',
        groupId: 'group-1',
        pinnedSplitId: null,
        allocationCount: 0,
        currency: 'HKD',
        sharedCurrency: 'HKD',
      }),
    ).toEqual([]);
    expect(
      groupSettlementViolations({
        id: 'g1',
        groupId: 'group-1',
        pinnedSplitId: null,
        allocationCount: 0,
        currency: 'USD',
        sharedCurrency: 'HKD',
        deleted: true,
      }),
    ).toEqual([]);
  });

  it('ignores direct payments', () => {
    expect(
      groupSettlementViolations({
        id: 'd1',
        groupId: null,
        pinnedSplitId: 'split-1',
        allocationCount: 1,
      }),
    ).toEqual([]);
  });
});

describe('groupSplitViolations', () => {
  it('accepts a clean group split', () => {
    expect(
      groupSplitViolations({
        id: 's1',
        settledCents: 0,
        settledAt: null,
        allocationCount: 0,
      }),
    ).toEqual([]);
  });

  it('flags projections or allocations left on a group split', () => {
    expect(
      groupSplitViolations({
        id: 's1',
        settledCents: 100,
        settledAt: day(2),
        allocationCount: 1,
      }),
    ).toEqual([
      'split s1: group split settledAmount 100 must be 0',
      'split s1: group split settledAt must be null',
      'split s1: group split holds 1 allocation(s)',
    ]);
  });
});

describe('allocationScopeViolations', () => {
  it('accepts direct-to-direct allocations', () => {
    expect(
      allocationScopeViolations([
        {
          id: 'a1',
          settlementId: 's1',
          splitId: 'sp1',
          settlementGroupId: null,
          splitGroupId: null,
        },
      ]),
    ).toEqual([]);
  });

  it('flags allocations touching a group settlement or group split', () => {
    expect(
      allocationScopeViolations([
        {
          id: 'a1',
          settlementId: 's1',
          splitId: 'sp1',
          settlementGroupId: 'group-1',
          splitGroupId: null,
        },
        {
          id: 'a2',
          settlementId: 's2',
          splitId: 'sp2',
          settlementGroupId: null,
          splitGroupId: 'group-1',
        },
      ]),
    ).toEqual([
      'allocation a1 (s1 -> sp1): group allocation is not allowed',
      'allocation a2 (s2 -> sp2): group allocation is not allowed',
    ]);
  });
});
