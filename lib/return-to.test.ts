import { describe, expect, it } from 'vitest';

import { safeReturnTo } from '@/lib/return-to';

describe('safeReturnTo', () => {
  it('keeps an internal absolute path', () => {
    expect(safeReturnTo('/people/abc')).toBe('/people/abc');
    expect(safeReturnTo('/expenses')).toBe('/expenses');
  });

  it('falls back for missing, external, or protocol-relative values', () => {
    expect(safeReturnTo(undefined)).toBe('/dashboard');
    expect(safeReturnTo('')).toBe('/dashboard');
    expect(safeReturnTo(null)).toBe('/dashboard');
    expect(safeReturnTo('https://evil.example')).toBe('/dashboard');
    expect(safeReturnTo('//evil.example')).toBe('/dashboard');
    expect(safeReturnTo('/\\evil.example')).toBe('/dashboard');
    expect(safeReturnTo('/\t/evil.example')).toBe('/dashboard');
    expect(safeReturnTo('/\n/evil.example')).toBe('/dashboard');
    expect(safeReturnTo('/\r/evil.example')).toBe('/dashboard');
    expect(safeReturnTo('people/abc')).toBe('/dashboard');
  });

  it('falls back for non-string runtime values', () => {
    expect(safeReturnTo(['/a', '/b'] as unknown as string)).toBe('/dashboard');
    expect(safeReturnTo(123 as unknown as string)).toBe('/dashboard');
  });

  it('uses a custom fallback', () => {
    expect(safeReturnTo('https://evil.example', '/people/g1')).toBe('/people/g1');
    expect(safeReturnTo('/expenses', '/people/g1')).toBe('/expenses');
  });
});
