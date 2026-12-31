import { describe, expect, it } from 'vitest';

import {
  buildGroupPlanShareMessage,
  buildGroupPlanShareSnapshot,
  formatShareDateTime,
  type GroupPlanShareExpense,
  type GroupPlanShareRow,
  type GroupPlanShareSnapshotInput,
} from './group-plan-share';

const at = (iso: string) => new Date(iso);

function expense(
  overrides: Partial<GroupPlanShareExpense> & Pick<GroupPlanShareExpense, 'paidById' | 'splits'>,
): GroupPlanShareExpense {
  return {
    note: 'Dinner',
    occurredAt: at('2026-12-01T00:00:00.000Z'),
    createdAt: at('2026-12-01T01:00:00.000Z'),
    currency: 'HKD',
    amount: '196.00',
    ...overrides,
  };
}

function row(
  debtorId: string,
  creditorId: string,
  currency: string,
  amountCents: number,
  names: [string, string] = [debtorId, creditorId],
): GroupPlanShareRow {
  return {
    debtorId,
    debtorName: names[0],
    creditorId,
    creditorName: names[1],
    currency,
    amountCents,
  };
}

function input(overrides: Partial<GroupPlanShareSnapshotInput> = {}): GroupPlanShareSnapshotInput {
  return {
    groupName: 'tamchelgel',
    sharedCurrency: 'HKD',
    sharedAt: at('2026-12-31T04:00:00.000Z'),
    expiresAt: at('2027-01-03T04:00:00.000Z'),
    memberIds: ['u-tam', 'u-chel', 'u-angel'],
    names: new Map([
      ['u-tam', 'Tamara Yustian'],
      ['u-chel', 'Chelsea Min'],
      ['u-angel', 'Angel Lee'],
    ]),
    expenses: [],
    plan: [],
    rates: new Map(),
    planView: 'converted',
    ...overrides,
  };
}

describe('buildGroupPlanShareSnapshot', () => {
  it('converts foreign plan rows to shared currency with exact rounding', () => {
    const snapshot = buildGroupPlanShareSnapshot(
      input({
        plan: [
          row('u-tam', 'u-chel', 'USD', 4000),
          row('u-tam', 'u-angel', 'HKD', 19600),
          row('u-chel', 'u-angel', 'CNY', 333),
          row('u-angel', 'u-chel', 'EUR', 12345),
        ],
        rates: new Map([
          ['USD', { rate: '7.8', toCurrency: 'HKD' }],
          ['CNY', { rate: '1.5', toCurrency: 'HKD' }],
          ['EUR', { rate: '1.005', toCurrency: 'HKD' }],
        ]),
      }),
    );

    expect(snapshot.plan).toEqual([
      {
        debtorName: 'Tamara Yustian',
        creditorName: 'Chelsea Min',
        currency: 'USD',
        amountCents: 4000,
        convertedCents: 31200,
      },
      {
        debtorName: 'Tamara Yustian',
        creditorName: 'Angel Lee',
        currency: 'HKD',
        amountCents: 19600,
        convertedCents: 19600,
      },
      {
        debtorName: 'Chelsea Min',
        creditorName: 'Angel Lee',
        currency: 'CNY',
        amountCents: 333,
        convertedCents: 500,
      },
      {
        debtorName: 'Angel Lee',
        creditorName: 'Chelsea Min',
        currency: 'EUR',
        amountCents: 12345,
        convertedCents: 12407,
      },
    ]);
    expect(snapshot.rates).toEqual({
      CNY: { rate: '1.5', toCurrency: 'HKD' },
      EUR: { rate: '1.005', toCurrency: 'HKD' },
      HKD: { rate: '1', toCurrency: 'HKD' },
      USD: { rate: '7.8', toCurrency: 'HKD' },
    });
  });

  it('supports a non-HKD shared currency and does not duplicate same-currency conversions', () => {
    const snapshot = buildGroupPlanShareSnapshot(
      input({
        sharedCurrency: 'USD',
        plan: [row('u-tam', 'u-chel', 'USD', 4000), row('u-tam', 'u-angel', 'HKD', 7800)],
        rates: new Map([['HKD', { rate: '0.128205', toCurrency: 'USD' }]]),
      }),
    );

    expect(snapshot.plan[0].convertedCents).toBe(4000);
    expect(snapshot.plan[1].convertedCents).toBe(1000);
    expect(snapshot.rates.USD).toEqual({ rate: '1', toCurrency: 'USD' });

    const message = buildGroupPlanShareMessage(snapshot, 'https://stewards.example/share/tok');
    expect(message).toContain('Tamara Yustian → Chelsea Min: US$40.00\n');
    expect(message).toContain('Tamara Yustian → Angel Lee: HK$78.00 (≈ US$10.00)');
  });

  it('returns null for missing, mismatched, invalid, or target-mismatched rates', () => {
    const snapshot = buildGroupPlanShareSnapshot(
      input({
        plan: [
          row('u-tam', 'u-chel', 'USD', 4000),
          row('u-tam', 'u-angel', 'CNY', 10000),
          row('u-tam', 'u-angel', 'EUR', 5000),
          row('u-tam', 'u-chel', 'JPY', 1000),
        ],
        rates: new Map([
          ['USD', null],
          ['CNY', { rate: '1.15', toCurrency: 'USD' }],
          ['EUR', { rate: 'not-a-rate', toCurrency: 'HKD' }],
        ]),
      }),
    );

    expect(snapshot.plan.map((p) => p.convertedCents)).toEqual([null, null, null, null]);
    expect(snapshot.receiverConvertedTotals).toEqual([
      { name: 'Angel Lee', convertedCents: null },
      { name: 'Chelsea Min', convertedCents: null },
    ]);
  });

  it('disambiguates duplicate names across every snapshot section and never exposes IDs', () => {
    const names = new Map([
      ['u-2', 'Alex'],
      ['u-1', 'Alex'],
      ['u-3', 'Alex'],
      ['u-4', 'Sam'],
      ['u-0', 'Sam'],
    ]);
    const snapshot = buildGroupPlanShareSnapshot(
      input({
        memberIds: ['u-2', 'u-1'],
        names,
        expenses: [
          expense({
            note: 'Taxi',
            paidById: 'u-3',
            amount: '60.00',
            splits: [
              { userId: 'u-3', amount: '20.00' },
              { userId: 'u-4', amount: '20.00' },
              { userId: 'u-0', amount: '20.00' },
            ],
          }),
        ],
        plan: [row('u-4', 'u-3', 'HKD', 2000), row('u-0', 'u-2', 'HKD', 3000)],
      }),
    );

    expect(snapshot.members).toEqual([{ name: 'Alex' }, { name: 'Alex (2)' }]);
    expect(snapshot.expenses[0].paidByName).toBe('Alex (3)');
    expect(snapshot.expenses[0].splits).toEqual([
      { name: 'Alex (3)', amountCents: 2000 },
      { name: 'Sam', amountCents: 2000 },
      { name: 'Sam (2)', amountCents: 2000 },
    ]);
    expect(snapshot.plan).toEqual([
      {
        debtorName: 'Sam (2)',
        creditorName: 'Alex (3)',
        currency: 'HKD',
        amountCents: 2000,
        convertedCents: 2000,
      },
      {
        debtorName: 'Sam',
        creditorName: 'Alex',
        currency: 'HKD',
        amountCents: 3000,
        convertedCents: 3000,
      },
    ]);
    expect(snapshot.receiverTotals).toEqual([
      { name: 'Alex', currency: 'HKD', amountCents: 3000 },
      { name: 'Alex (3)', currency: 'HKD', amountCents: 2000 },
    ]);
    expect(snapshot.receiverConvertedTotals).toEqual([
      { name: 'Alex', convertedCents: 3000 },
      { name: 'Alex (3)', convertedCents: 2000 },
    ]);

    const serialized = JSON.stringify(snapshot);
    for (const id of names.keys()) {
      expect(serialized).not.toContain(id);
    }
    expect(serialized).not.toContain('"debtorId"');
    expect(serialized).not.toContain('"userId"');
  });

  it('falls back to row names or Unknown member when a name is missing', () => {
    const snapshot = buildGroupPlanShareSnapshot(
      input({
        memberIds: ['u-1'],
        names: new Map(),
        plan: [
          {
            debtorId: 'u-x',
            debtorName: 'Ledger Debtor',
            creditorId: 'u-y',
            creditorName: 'Ledger Creditor',
            currency: 'HKD',
            amountCents: 1000,
          },
        ],
      }),
    );

    expect(snapshot.members).toEqual([{ name: 'Unknown member' }]);
    expect(snapshot.plan[0].debtorName).toBe('Ledger Debtor');
    expect(snapshot.plan[0].creditorName).toBe('Ledger Creditor');
  });

  it('sorts expenses newest first, falling back to createdAt, and keeps recorded natural shares', () => {
    const snapshot = buildGroupPlanShareSnapshot(
      input({
        expenses: [
          expense({
            note: 'Old no occurredAt',
            occurredAt: null,
            createdAt: at('2026-12-02T10:00:00.000Z'),
            paidById: 'u-tam',
            amount: '90.50',
            splits: [
              { userId: 'u-tam', amount: '30.20' },
              { userId: 'u-chel', amount: '60.30' },
            ],
          }),
          expense({
            note: 'Newest',
            occurredAt: at('2026-12-05T00:00:00.000Z'),
            createdAt: at('2026-12-05T01:00:00.000Z'),
            paidById: 'u-chel',
            amount: '40.00',
            splits: [{ userId: 'u-tam', amount: '40.00' }],
          }),
          expense({
            note: 'Tie earlier created',
            occurredAt: at('2026-12-02T10:00:00.000Z'),
            createdAt: at('2026-12-02T09:00:00.000Z'),
            paidById: 'u-angel',
            amount: '10.10',
            splits: [{ userId: 'u-tam', amount: '10.10' }],
          }),
          expense({
            note: 'Tie later created',
            occurredAt: at('2026-12-02T10:00:00.000Z'),
            createdAt: at('2026-12-02T11:00:00.000Z'),
            paidById: 'u-angel',
            amount: '12.34',
            splits: [{ userId: 'u-tam', amount: '12.34' }],
          }),
        ],
      }),
    );

    expect(snapshot.expenses.map((e) => e.note)).toEqual([
      'Newest',
      'Tie later created',
      'Old no occurredAt',
      'Tie earlier created',
    ]);
    const old = snapshot.expenses.find((e) => e.note === 'Old no occurredAt');
    expect(old).toEqual({
      note: 'Old no occurredAt',
      occurredAt: '2026-12-02T10:00:00.000Z',
      currency: 'HKD',
      amountCents: 9050,
      paidByName: 'Tamara Yustian',
      splits: [
        { name: 'Chelsea Min', amountCents: 6030 },
        { name: 'Tamara Yustian', amountCents: 3020 },
      ],
    });
  });

  it('aggregates native receiver totals per currency and sums converted row values', () => {
    const snapshot = buildGroupPlanShareSnapshot(
      input({
        plan: [
          row('u-tam', 'u-chel', 'USD', 4000),
          row('u-tam', 'u-chel', 'USD', 1000),
          row('u-angel', 'u-chel', 'HKD', 19600),
          row('u-tam', 'u-angel', 'HKD', 5000),
        ],
        rates: new Map([['USD', { rate: '7.8', toCurrency: 'HKD' }]]),
      }),
    );

    expect(snapshot.receiverTotals).toEqual([
      { name: 'Angel Lee', currency: 'HKD', amountCents: 5000 },
      { name: 'Chelsea Min', currency: 'HKD', amountCents: 19600 },
      { name: 'Chelsea Min', currency: 'USD', amountCents: 5000 },
    ]);
    expect(snapshot.receiverConvertedTotals).toEqual([
      { name: 'Angel Lee', convertedCents: 5000 },
      { name: 'Chelsea Min', convertedCents: 58600 },
    ]);
  });

  it('marks a receiver combined converted total null when any received currency lacks a rate', () => {
    const snapshot = buildGroupPlanShareSnapshot(
      input({
        plan: [
          row('u-tam', 'u-chel', 'USD', 4000),
          row('u-angel', 'u-chel', 'CNY', 1000),
          row('u-tam', 'u-angel', 'HKD', 5000),
        ],
        rates: new Map([
          ['USD', { rate: '7.8', toCurrency: 'HKD' }],
          ['CNY', null],
        ]),
      }),
    );

    expect(snapshot.receiverConvertedTotals).toEqual([
      { name: 'Angel Lee', convertedCents: 5000 },
      { name: 'Chelsea Min', convertedCents: null },
    ]);
    expect(snapshot.receiverTotals.filter((t) => t.name === 'Chelsea Min')).toEqual([
      { name: 'Chelsea Min', currency: 'CNY', amountCents: 1000 },
      { name: 'Chelsea Min', currency: 'USD', amountCents: 4000 },
    ]);
  });

  it('produces sorted, stable rates and deterministic output', () => {
    const base = input({
      plan: [row('u-tam', 'u-chel', 'USD', 4000)],
      rates: new Map([
        ['USD', { rate: '7.8', toCurrency: 'HKD' }],
        ['CNY', { rate: '1.15', toCurrency: 'HKD' }],
      ]),
    });
    const reversed = input({
      plan: [row('u-tam', 'u-chel', 'USD', 4000)],
      rates: new Map([
        ['CNY', { rate: '1.15', toCurrency: 'HKD' }],
        ['USD', { rate: '7.8', toCurrency: 'HKD' }],
      ]),
    });

    const a = buildGroupPlanShareSnapshot(base);
    const b = buildGroupPlanShareSnapshot(reversed);
    expect(Object.keys(a.rates)).toEqual(['CNY', 'HKD', 'USD']);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a.sharedAt).toBe('2026-12-31T04:00:00.000Z');
    expect(a.expiresAt).toBe('2027-01-03T04:00:00.000Z');
    expect(a.version).toBe(2);
    expect(a.planView).toBe('converted');
  });

  it('records a native view snapshot with per-currency rows and no converted noise', () => {
    const snapshot = buildGroupPlanShareSnapshot(
      input({
        planView: 'native',
        plan: [row('u-tam', 'u-chel', 'USD', 4000), row('u-tam', 'u-angel', 'HKD', 19600)],
        rates: new Map([['USD', { rate: '7.8', toCurrency: 'HKD' }]]),
      }),
    );

    expect(snapshot.version).toBe(2);
    expect(snapshot.planView).toBe('native');
    expect(snapshot.plan.map((row) => row.convertedCents)).toEqual([null, null]);
    expect(snapshot.receiverConvertedTotals).toEqual([]);
    expect(snapshot.receiverTotals).toEqual([
      { name: 'Angel Lee', currency: 'HKD', amountCents: 19600 },
      { name: 'Chelsea Min', currency: 'USD', amountCents: 4000 },
    ]);

    const message = buildGroupPlanShareMessage(snapshot, 'https://stewards.example/share/tok');
    expect(message).toContain('Tamara Yustian → Chelsea Min: US$40.00\n');
    expect(message).toContain('Tamara Yustian → Angel Lee: HK$196.00');
    expect(message).not.toContain('≈');
    expect(message).toContain('Chelsea Min: US$40.00');
    expect(message).toContain('Angel Lee: HK$196.00');
  });

  it('renders a converted snapshot with one shared currency and no approximation noise', () => {
    const snapshot = buildGroupPlanShareSnapshot(
      input({
        planView: 'converted',
        sharedCurrency: 'USD',
        plan: [row('u-tam', 'u-chel', 'USD', 1000)],
        rates: new Map(),
      }),
    );

    expect(snapshot.plan).toEqual([
      {
        debtorName: 'Tamara Yustian',
        creditorName: 'Chelsea Min',
        currency: 'USD',
        amountCents: 1000,
        convertedCents: 1000,
      },
    ]);
    const message = buildGroupPlanShareMessage(snapshot, 'https://stewards.example/share/tok');
    expect(message).toContain('Tamara Yustian → Chelsea Min: US$10.00\n');
    expect(message).not.toContain('≈');
  });
});

describe('buildGroupPlanShareMessage', () => {
  const url = 'https://stewards.example/share/token123';

  it('renders a pure HKD plan without any converted parentheses', () => {
    const snapshot = buildGroupPlanShareSnapshot(
      input({
        plan: [row('u-tam', 'u-chel', 'HKD', 4000), row('u-tam', 'u-angel', 'HKD', 19600)],
      }),
    );

    const message = buildGroupPlanShareMessage(snapshot, url);
    expect(message).toBe(
      [
        'Stewards — tamchelgel settlement plan',
        '',
        'Tamara Yustian → Chelsea Min: HK$40.00',
        'Tamara Yustian → Angel Lee: HK$196.00',
        '',
        'To receive:',
        'Angel Lee: HK$196.00',
        'Chelsea Min: HK$40.00',
        '',
        'View all expenses and the plan (read-only, no account needed):',
        url,
        '',
        'Snapshot shared 31 Dec · link expires in 3 days.',
      ].join('\n'),
    );
    expect(message).not.toContain('≈');
  });

  it('formats mixed rows with conversion once and renders the receiver totals', () => {
    const snapshot = buildGroupPlanShareSnapshot(
      input({
        plan: [row('u-tam', 'u-chel', 'USD', 4000), row('u-tam', 'u-angel', 'HKD', 19600)],
        rates: new Map([['USD', { rate: '7.8', toCurrency: 'HKD' }]]),
      }),
    );

    const message = buildGroupPlanShareMessage(snapshot, url);
    expect(message).toBe(
      [
        'Stewards — tamchelgel settlement plan',
        '',
        'Tamara Yustian → Chelsea Min: US$40.00 (≈ HK$312.00)',
        'Tamara Yustian → Angel Lee: HK$196.00',
        '',
        'To receive:',
        'Angel Lee: HK$196.00',
        'Chelsea Min: US$40.00 (≈ HK$312.00)',
        '',
        'View all expenses and the plan (read-only, no account needed):',
        url,
        '',
        'Snapshot shared 31 Dec · link expires in 3 days.',
      ].join('\n'),
    );
    expect(message).not.toContain('HK$196.00 (≈');
  });

  it('shows combined converted total once for a multi-currency receiver with complete rates', () => {
    const snapshot = buildGroupPlanShareSnapshot(
      input({
        plan: [row('u-tam', 'u-chel', 'USD', 4000), row('u-angel', 'u-chel', 'HKD', 19600)],
        rates: new Map([['USD', { rate: '7.8', toCurrency: 'HKD' }]]),
      }),
    );

    const message = buildGroupPlanShareMessage(snapshot, url);
    expect(message).toContain('Chelsea Min: HK$196.00 + US$40.00 (≈ HK$508.00)');
  });

  it('omits converted payment amounts and notes unavailable receiver conversion when rate is missing', () => {
    const snapshot = buildGroupPlanShareSnapshot(
      input({
        plan: [row('u-tam', 'u-chel', 'USD', 4000), row('u-angel', 'u-chel', 'CNY', 1000)],
        rates: new Map([
          ['USD', { rate: '7.8', toCurrency: 'HKD' }],
          ['CNY', null],
        ]),
      }),
    );

    const message = buildGroupPlanShareMessage(snapshot, url);
    expect(message).toContain('Tamara Yustian → Chelsea Min: US$40.00 (≈ HK$312.00)');
    expect(message).toContain('Angel Lee → Chelsea Min: CN¥10.00');
    expect(message).not.toContain('CN¥10.00 (≈');
    expect(message).toContain('Chelsea Min: CN¥10.00 + US$40.00 (converted total unavailable)');
  });

  it('renders the square state while still including the link and expiry', () => {
    const snapshot = buildGroupPlanShareSnapshot(
      input({
        expenses: [
          expense({
            note: 'Snacks',
            paidById: 'u-tam',
            splits: [{ userId: 'u-chel', amount: '20.00' }],
          }),
        ],
      }),
    );

    const message = buildGroupPlanShareMessage(snapshot, url);
    expect(message).toBe(
      [
        'Stewards — tamchelgel settlement plan',
        '',
        "Everyone's square — nothing to send.",
        '',
        'View all expenses and the plan (read-only, no account needed):',
        url,
        '',
        'Snapshot shared 31 Dec · link expires in 3 days.',
      ].join('\n'),
    );
    expect(message).not.toContain('To receive:');
    expect(snapshot.expenses).toHaveLength(1);
  });

  it('formats share expiry date and time in UTC', () => {
    expect(formatShareDateTime('2026-12-31T09:05:00.000Z')).toBe('31 Dec 09:05 UTC');
  });

  it('contains no user IDs, emails, or phone numbers', () => {
    const snapshot = buildGroupPlanShareSnapshot(
      input({
        names: new Map([
          ['u-tam', 'Tamara Yustian'],
          ['u-chel', 'Chelsea Min'],
          ['u-angel', 'Angel Lee'],
        ]),
        expenses: [
          expense({
            note: 'Dinner',
            paidById: 'u-tam',
            splits: [
              { userId: 'u-tam', amount: '100.00' },
              { userId: 'u-chel', amount: '96.00' },
            ],
          }),
        ],
        plan: [row('u-tam', 'u-chel', 'USD', 4000)],
        rates: new Map([['USD', { rate: '7.8', toCurrency: 'HKD' }]]),
      }),
    );

    const message = buildGroupPlanShareMessage(snapshot, url);
    for (const forbidden of ['u-tam', 'u-chel', 'u-angel', '@', '+852']) {
      expect(message).not.toContain(forbidden);
    }
  });
});
