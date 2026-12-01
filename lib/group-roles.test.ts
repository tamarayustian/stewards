import { describe, expect, it } from 'vitest';
import { canInvite, canManageGroup, toGroupRole } from './group-roles';

describe('toGroupRole', () => {
  it('keeps owner and treats everything else as member', () => {
    expect(toGroupRole('owner')).toBe('owner');
    expect(toGroupRole('member')).toBe('member');
    expect(toGroupRole('admin')).toBe('member');
    expect(toGroupRole(null)).toBe('member');
    expect(toGroupRole(undefined)).toBe('member');
  });
});

describe('canManageGroup', () => {
  it('allows the owner', () => {
    expect(canManageGroup('owner')).toBe(true);
  });

  it('denies members', () => {
    expect(canManageGroup('member')).toBe(false);
  });

  it('denies unknown, missing and malformed roles', () => {
    expect(canManageGroup('admin')).toBe(false);
    expect(canManageGroup('')).toBe(false);
    expect(canManageGroup(null)).toBe(false);
    expect(canManageGroup(undefined)).toBe(false);
  });
});

describe('canInvite', () => {
  it('allows only the owner', () => {
    expect(canInvite('owner')).toBe(true);
    expect(canInvite('member')).toBe(false);
    expect(canInvite(null)).toBe(false);
  });
});
