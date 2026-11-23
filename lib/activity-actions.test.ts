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
    groupArchived: true,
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
});
