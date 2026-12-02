import { describe, expect, it } from 'vitest';
import {
  canInvite,
  canManageGroup,
  isAccountBackedMember,
  mergeGroupRoles,
  toGroupRole,
} from './group-roles';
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

describe('isAccountBackedMember', () => {
  it('accepts a live user with an email', () => {
    expect(isAccountBackedMember({ email: 'friend@example.com', deletedAt: null })).toBe(true);
  });

  it('rejects a ghost contact with no email', () => {
    expect(isAccountBackedMember({ email: null, deletedAt: null })).toBe(false);
    expect(isAccountBackedMember({ email: '', deletedAt: null })).toBe(false);
  });

  it('rejects a soft-deleted user', () => {
    expect(
      isAccountBackedMember({ email: 'gone@example.com', deletedAt: new Date('2026-11-01') }),
    ).toBe(false);
  });
});

describe('mergeGroupRoles', () => {
  it('keeps owner when the absorbed role is owner and the survivor is a member', () => {
    expect(mergeGroupRoles('member', 'owner')).toBe('owner');
    expect(mergeGroupRoles('owner', 'member')).toBe('owner');
  });

  it('keeps owner when both sides are owners', () => {
    expect(mergeGroupRoles('owner', 'owner')).toBe('owner');
  });

  it('stays member when neither side is an owner', () => {
    expect(mergeGroupRoles('member', 'member')).toBe('member');
    expect(mergeGroupRoles('admin', null)).toBe('member');
  });
});
