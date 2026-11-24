import { describe, expect, it } from 'vitest';

import { claimInitial, claimMeta } from './claim-view';

describe('claimMeta', () => {
  it('uses the singular for one expense', () => {
    expect(claimMeta({ adderName: 'Alex', sharedExpenseCount: 1 })).toBe(
      'Added by Alex · 1 expense',
    );
  });
  it('pluralises many expenses', () => {
    expect(claimMeta({ adderName: 'Alex', sharedExpenseCount: 3 })).toBe(
      'Added by Alex · 3 expenses',
    );
  });
  it('falls back when the adder is unknown', () => {
    expect(claimMeta({ adderName: null, sharedExpenseCount: 0 })).toBe(
      'Contact record · 0 expenses',
    );
  });
});

describe('claimInitial', () => {
  it('uppercases the first letter', () => expect(claimInitial('pip')).toBe('P'));
  it('trims surrounding whitespace', () => expect(claimInitial('  Sam ')).toBe('S'));
  it('falls back for a blank name', () => expect(claimInitial('   ')).toBe('?'));
});
