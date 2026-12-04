import { describe, expect, it } from 'vitest';
import {
  hasPaymentDetails,
  normalizeFpsId,
  normalizePaymeLink,
  parsePaymentDetails,
  paymentLines,
} from './payments';

describe('normalizeFpsId', () => {
  it('treats blank input as removed', () => {
    expect(normalizeFpsId('   ')).toEqual({ value: null });
  });

  it('keeps the identifier as typed, trimmed', () => {
    expect(normalizeFpsId(' 9123 4567 ')).toEqual({ value: '9123 4567' });
    expect(normalizeFpsId('me@example.com')).toEqual({ value: 'me@example.com' });
  });

  it('rejects line breaks and runaway input', () => {
    expect(normalizeFpsId('9123\n4567')).toEqual({ error: 'FPS ID cannot contain line breaks.' });
    expect(normalizeFpsId('9'.repeat(65))).toEqual({
      error: 'Keep the FPS ID under 64 characters.',
    });
  });
});

describe('normalizePaymeLink', () => {
  it('treats blank input as removed', () => {
    expect(normalizePaymeLink('')).toEqual({ value: null });
  });

  it('accepts the short form, the full form, and stray whitespace', () => {
    expect(normalizePaymeLink('payme.hsbc/tamara')).toEqual({
      value: 'https://payme.hsbc/tamara',
    });
    expect(normalizePaymeLink(' https://payme.hsbc.com/tamara.1/ ')).toEqual({
      value: 'https://payme.hsbc/tamara.1',
    });
  });

  it('rejects anything that is not a PayMe link', () => {
    expect(normalizePaymeLink('https://example.com/payme')).toEqual({
      error: 'Paste your PayMe link, like payme.hsbc/yourname.',
    });
    expect(normalizePaymeLink('payme.hsbc/')).toEqual({
      error: 'Paste your PayMe link, like payme.hsbc/yourname.',
    });
  });
});

describe('parsePaymentDetails', () => {
  it('allows both fields to be empty', () => {
    expect(parsePaymentDetails('', '')).toEqual({
      value: { fpsId: null, paymeLink: null },
    });
  });

  it('returns the first invalid field', () => {
    expect(parsePaymentDetails('9123\n4567', 'nope')).toEqual({
      error: 'FPS ID cannot contain line breaks.',
    });
  });
});

describe('payment lines', () => {
  it('knows when there is nothing to show', () => {
    expect(hasPaymentDetails({ fpsId: null, paymeLink: null })).toBe(false);
    expect(paymentLines({ fpsId: null, paymeLink: null })).toEqual([]);
  });

  it('orders FPS before PayMe', () => {
    expect(paymentLines({ fpsId: '9123 4567', paymeLink: 'https://payme.hsbc/tamara' })).toEqual([
      'FPS · 9123 4567',
      'PayMe · https://payme.hsbc/tamara',
    ]);
  });
});
