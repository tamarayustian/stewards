import { describe, expect, it } from 'vitest';

import { activityRowActions } from './activity-actions';
import type { ActivityItem } from './expenses';
import { Prisma } from '@/lib/generated/prisma/browser';

const zero = new Prisma.Decimal(0);

function item(overrides: Partial<ActivityItem>): ActivityItem {
  return {
    id: 'expense-1',
    amount: new Prisma.Decimal('100.00'),
    currency: 'HKD',
    note: null,
    context: 'Sunday Table',
    paidByName: 'Alex',
    occurredAt: new Date('2026-11-01'),
    createdAt: new Date('2026-11-01'),
    isPayer: false,
    unsettled: true,
    hasSettled: false,
    myShare: new Prisma.Decimal('25.00'),
    shareAmount: new Prisma.Decimal('25.00'),
    participantCount: 4,
    borrowerId: null,
    groupId: null,
    groupOpen: false,
    groupArchived: true,
    involved: true,
    ...overrides,
  };
}

describe('activityRowActions', () => {
  it('keeps settlement available on an archived group row', () => {
    expect(activityRowActions(item({}))).toMatchObject({ settle: true, manage: false });
  });

  it('keeps mark-unpaid available for a settled share in an archived group', () => {
    const actions = activityRowActions(item({ unsettled: false, hasSettled: true, myShare: zero }));
    expect(actions).toMatchObject({ markUnpaid: true, manage: false, settle: false });
  });

  it('keeps mark-received available for a payer in an archived group', () => {
    const actions = activityRowActions(
      item({ isPayer: true, myShare: zero, shareAmount: zero, borrowerId: 'borrower-1' }),
    );
    expect(actions).toMatchObject({ markReceived: true, manage: false });
  });

  it('keeps the reminder link on an archived group row outside the group page', () => {
    const actions = activityRowActions(item({ isPayer: true, myShare: zero, shareAmount: zero }));
    expect(actions).toMatchObject({ remind: true, manage: false });
  });

  it('hides every non-settlement control on the archived group page', () => {
    const payer = activityRowActions(
      item({ isPayer: true, myShare: zero, shareAmount: zero }),
      true,
    );
    const borrower = activityRowActions(item({}), true);
    expect(payer).toMatchObject({ remind: false, manage: false });
    expect(borrower).toMatchObject({ settle: true, manage: false });
  });

  it('offers edit/delete for a live group row', () => {
    expect(activityRowActions(item({ groupArchived: false }))).toMatchObject({
      manage: true,
      settle: true,
    });
  });

  it('gives group rows only the manage menu, never per-share settlement controls', () => {
    expect(
      activityRowActions(
        item({
          groupId: 'group-1',
          groupOpen: true,
          groupArchived: false,
          unsettled: true,
          hasSettled: true,
          myShare: new Prisma.Decimal('25.00'),
          borrowerId: 'borrower-1',
        }),
      ),
    ).toEqual({
      settle: false,
      markUnpaid: false,
      markReceived: false,
      remind: false,
      manage: true,
    });
  });

  it('hides group-row management when archived or read-only', () => {
    const archived = item({ groupId: 'group-1', groupArchived: true });
    const readOnly = item({ groupId: 'group-1', groupArchived: false });

    expect(activityRowActions(archived)).toMatchObject({ manage: false });
    expect(activityRowActions(readOnly, true)).toMatchObject({ manage: false });
  });

  it('hides management on group rows the viewer is not part of', () => {
    const actions = activityRowActions(
      item({
        groupId: 'group-1',
        groupArchived: false,
        involved: false,
        isPayer: false,
        myShare: zero,
        shareAmount: zero,
      }),
    );
    expect(actions.manage).toBe(false);
  });
});
