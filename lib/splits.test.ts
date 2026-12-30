import { describe, expect, it } from 'vitest';
import { equalParticipantAmounts, formatAmount, totalCents } from './splits';

const people = [
  { id: 'me', name: 'You' },
  { id: 'alex', name: 'Alex' },
  { id: 'sam', name: 'Sam' },
];

describe('equalParticipantAmounts', () => {
  it('gives every participant a natural share, including the payer', () => {
    expect(equalParticipantAmounts(people, '30.00', 'me')).toEqual({
      me: '10.00',
      alex: '10.00',
      sam: '10.00',
    });
  });

  it('gives the payer the first extra cent regardless of participant order', () => {
    expect(equalParticipantAmounts(people, '10.01', 'me')).toEqual({
      me: '3.34',
      alex: '3.34',
      sam: '3.33',
    });
    expect(equalParticipantAmounts([people[2]!, people[0]!, people[1]!], '10.01', 'me')).toEqual({
      me: '3.34',
      alex: '3.33',
      sam: '3.34',
    });
    expect(Object.values(equalParticipantAmounts(people, '30.00', 'me'))).not.toContain('0.00');
  });

  it('gives the first extra cent to the payer, then one cent each in order', () => {
    // 90.26 / 3 = 30.08 remainder 2: payer and next person get 30.09.
    expect(equalParticipantAmounts(people, '90.26', 'sam')).toEqual({
      me: '30.09',
      alex: '30.08',
      sam: '30.09',
    });
    expect(equalParticipantAmounts(people, '90.26', 'me')).toEqual({
      me: '30.09',
      alex: '30.09',
      sam: '30.08',
    });
  });

  it('never piles leftover cents on one person', () => {
    const ten = Array.from({ length: 10 }, (_, i) => ({ id: `p${i}`, name: `P${i}` }));
    const out = equalParticipantAmounts(ten, '41.66', 'p5');
    expect(out).toEqual({
      p0: '4.17',
      p1: '4.17',
      p2: '4.17',
      p3: '4.17',
      p4: '4.17',
      p5: '4.17',
      p6: '4.16',
      p7: '4.16',
      p8: '4.16',
      p9: '4.16',
    });
  });

  it('falls back to participant order when the payer is missing', () => {
    expect(equalParticipantAmounts(people, '10.01', 'nobody')).toEqual({
      me: '3.34',
      alex: '3.34',
      sam: '3.33',
    });
  });

  it('gives the whole amount to a lone participant', () => {
    expect(equalParticipantAmounts([{ id: 'me', name: 'You' }], '25.00', 'me')).toEqual({
      me: '25.00',
    });
  });

  it('returns all zeros when there is no amount yet', () => {
    expect(equalParticipantAmounts(people, '', 'me')).toEqual({
      me: '0.00',
      alex: '0.00',
      sam: '0.00',
    });
  });

  it('always produces amounts that sum to the total and differ by at most one cent', () => {
    for (const amount of ['0.01', '1.00', '90.26', '41.66', '99.99', '1234.56']) {
      for (const payer of ['me', 'alex', 'sam']) {
        const out = equalParticipantAmounts(people, amount, payer);
        const values = people.map((p) => totalCents(out[p.id] ?? ''));
        expect(values.reduce((acc, v) => acc + v, 0)).toBe(totalCents(amount));
        expect(Math.max(...values) - Math.min(...values)).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe('totalCents', () => {
  it('parses decimal strings exactly into minor units', () => {
    expect(totalCents('10.01')).toBe(1001);
    expect(totalCents('0')).toBe(0);
    expect(totalCents('')).toBe(0);
    expect(totalCents('not money')).toBe(0);
  });

  it('formats back to two decimals', () => {
    expect(formatAmount(1001)).toBe('10.01');
    expect(formatAmount(0)).toBe('0.00');
  });
});
