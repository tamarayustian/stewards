import { EMAIL_RE } from '@/lib/auth-validation';

export type PeopleSearchInput =
  | { kind: 'email'; email: string }
  | { kind: 'phone'; digits: string }
  | { kind: 'invalid' };

/**
 * People search only accepts an identifier the searcher already knows: an exact
 * email address or a phone number. Names are deliberately not searchable, so
 * this never turns into a directory of registered users.
 */
export function parsePeopleSearchInput(raw: string): PeopleSearchInput {
  const value = raw.trim();
  if (!value) return { kind: 'invalid' };

  if (value.includes('@')) {
    return EMAIL_RE.test(value)
      ? { kind: 'email', email: value.toLowerCase() }
      : { kind: 'invalid' };
  }

  if (!/^[\d\s+().-]+$/.test(value)) return { kind: 'invalid' };

  const digits = value.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) return { kind: 'invalid' };
  return { kind: 'phone', digits };
}
