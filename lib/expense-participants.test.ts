import { describe, expect, it } from 'vitest';
import {
  eligibleEditParticipants,
  ineligibleNewParticipants,
  normalizeParticipantIds,
} from './expense-participants';

describe('normalizeParticipantIds', () => {
  it('keeps the submitted order', () => {
    expect(normalizeParticipantIds(['user-1', 'user-2'])).toEqual({
      ok: true,
      ids: ['user-1', 'user-2'],
    });
  });

  it('rejects an empty set', () => {
    expect(normalizeParticipantIds([])).toEqual({
      ok: false,
      error: 'Choose at least one person to include.',
    });
    expect(normalizeParticipantIds(['', ''])).toEqual({
      ok: false,
      error: 'Choose at least one person to include.',
    });
  });

  it('rejects duplicates', () => {
    expect(normalizeParticipantIds(['user-1', 'user-1'])).toEqual({
      ok: false,
      error: 'Each person can appear only once.',
    });
  });
});

describe('ineligibleNewParticipants', () => {
  it('allows existing participants whose eligibility has lapsed', () => {
    expect(ineligibleNewParticipants(['user-1', 'old'], ['old'], ['user-1'])).toEqual([]);
  });

  it('reports only new ids outside the allowed set', () => {
    expect(
      ineligibleNewParticipants(
        ['user-1', 'old', 'friend', 'stranger'],
        ['old'],
        ['user-1', 'friend'],
      ),
    ).toEqual(['stranger']);
  });

  it('treats every id as new when the expense has no splits yet', () => {
    expect(ineligibleNewParticipants(['friend', 'stranger'], [], ['friend'])).toEqual(['stranger']);
  });
});

describe('eligibleEditParticipants', () => {
  it('keeps a lapsed original participant re-addable', () => {
    const base = [{ id: 'member', name: 'Member' }];
    const original = [
      { id: 'lapsed', name: 'Lapsed' },
      { id: 'member', name: 'Old member name' },
    ];

    expect(eligibleEditParticipants(base, original, [])).toEqual([
      { id: 'member', name: 'Member' },
      { id: 'lapsed', name: 'Lapsed' },
    ]);
  });

  it('excludes people already on the expense', () => {
    expect(
      eligibleEditParticipants(
        [
          { id: 'member', name: 'Member' },
          { id: 'keep', name: 'Keep' },
        ],
        [{ id: 'lapsed', name: 'Lapsed' }],
        ['keep'],
      ),
    ).toEqual([
      { id: 'member', name: 'Member' },
      { id: 'lapsed', name: 'Lapsed' },
    ]);
  });
});
