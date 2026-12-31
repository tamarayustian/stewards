import { notFound, redirect } from 'next/navigation';

import { AddExpenseForm } from '@/components/add-expense-form';
import { PageHead } from '@/components/page-head';
import { getCurrentUser } from '@/lib/auth';
import db from '@/lib/db';
import { type Currency } from '@/lib/currencies';
import { expenseManageWhere } from '@/lib/expense-access';
import { expenseDateKey } from '@/lib/expense-date';
import { listGroups, listUsersForDirect } from '@/lib/expenses';
import { safeReturnTo } from '@/lib/return-to';

export default async function EditExpensePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ from?: string }>;
}) {
  const { id } = await params;

  const user = await getCurrentUser();

  if (!user) {
    redirect('/login');
  }

  const expense = await db.expense.findFirst({
    where: {
      id,
      deletedAt: null,
      ...expenseManageWhere(user.id),
    },
    include: {
      splits: { include: { user: { select: { id: true, name: true } } } },
      group: { select: { archivedAt: true } },
    },
  });

  if (!expense) {
    notFound();
  }

  if (expense.groupId && expense.group?.archivedAt) {
    redirect(`/people/${expense.groupId}`);
  }

  const query = await searchParams;
  const returnTo = safeReturnTo(
    query.from,
    expense.groupId ? `/people/${expense.groupId}` : '/dashboard',
  );

  const [groups, users, editGroupMembers] = await Promise.all([
    listGroups(user.id),
    listUsersForDirect(user.id),
    expense.groupId
      ? db.groupMember.findMany({
          where: { groupId: expense.groupId },
          select: { user: { select: { id: true, name: true } } },
          orderBy: { joinedAt: 'asc' },
        })
      : Promise.resolve([]),
  ]);

  const profile = await db.user.findUnique({ where: { id: user.id }, select: { currency: true } });
  const homeCurrency = (profile?.currency ?? 'HKD') as Currency;

  const initialExpense = {
    id: expense.id,
    groupId: expense.groupId,
    amount: expense.amount.toFixed(2),
    note: expense.note,
    occurredAt: expenseDateKey(expense.occurredAt ?? expense.createdAt),
    paidById: expense.paidById,
    participants: expense.splits.map((s) => ({
      id: s.userId,
      name: s.userId === user.id ? 'You' : s.user.name,
    })),
    splits: Object.fromEntries(expense.splits.map((s) => [s.userId, s.amount.toFixed(2)])),
  };

  return (
    <>
      <PageHead
        eyebrow={`Edit entry · ${homeCurrency}`}
        title="Edit the entry."
        sub="Split a shared cost with a group or directly with friends."
        meta="Editing · changes apply immediately"
      />
      <div className="mt-8">
        <AddExpenseForm
          groups={groups.filter((group) => !group.archived)}
          users={users}
          groupMembersForEdit={editGroupMembers.map((member) => ({
            id: member.user.id,
            name: member.user.name,
          }))}
          currentUserId={user.id}
          initialExpense={initialExpense}
          homeCurrency={homeCurrency}
          returnTo={returnTo}
        />
      </div>
    </>
  );
}
