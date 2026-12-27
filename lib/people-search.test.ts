import { describe, expect, it } from 'vitest';
import { parsePeopleSearchInput } from './people-search';

describe('parsePeopleSearchInput', () => {
  it('lowercases an exact email', () => {
    expect(parsePeopleSearchInput('  Amy@Example.com ')).toEqual({
      kind: 'email',
      email: 'amy@example.com',
    });
  });

  it('rejects a malformed email', () => {
    expect(parsePeopleSearchInput('amy@')).toEqual({ kind: 'invalid' });
  });

  it('strips formatting from a phone number', () => {
    expect(parsePeopleSearchInput('+852 9123-4567')).toEqual({
      kind: 'phone',
      digits: '85291234567',
    });
    expect(parsePeopleSearchInput('(912) 345 67')).toEqual({
      kind: 'phone',
      digits: '91234567',
    });
  });

  it('rejects phone numbers outside 7-15 digits', () => {
    expect(parsePeopleSearchInput('12345')).toEqual({ kind: 'invalid' });
    expect(parsePeopleSearchInput('1234567890123456')).toEqual({ kind: 'invalid' });
  });

  it('rejects names and other text — names are not searchable', () => {
    expect(parsePeopleSearchInput('Marco')).toEqual({ kind: 'invalid' });
    expect(parsePeopleSearchInput('Marco 9123 4567')).toEqual({ kind: 'invalid' });
    expect(parsePeopleSearchInput('   ')).toEqual({ kind: 'invalid' });
  });
});
