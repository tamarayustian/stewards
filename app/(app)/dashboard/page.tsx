import Link from 'next/link';
import { redirect } from 'next/navigation';

import { ActivityFeed } from '@/components/activity-feed';
import { BalanceStrip } from '@/components/balance-strip';
import { FirstRun } from '@/components/first-run';
import { FriendJoinedNotice } from '@/components/friend-joined-notice';
import { GroupJoinedNotice } from '@/components/group-joined-notice';
import { Money } from '@/components/money';
import { PageHead } from '@/components/page-head';
import { RemindCard } from '@/components/remind-card';
import { SectionLine } from '@/components/section-line';
import { SettleUpCard } from '@/components/settle-up-card';
import { TabHolders } from '@/components/tab-holders';
import { Button } from '@/components/ui/button';
import { getCurrentUser } from '@/lib/auth';
import { getCreditOnlyPairs, getPairBalances, loadPairCredits } from '@/lib/balances';
import { type Currency } from '@/lib/currencies';
import db from '@/lib/db';
import { formatMonthYear } from '@/lib/dates';
import { getActivity, getBalances, hasAnyActivity, type ActivityFilter } from '@/lib/expenses';
import { listPendingNotices } from '@/lib/invites';
import { formatMoney } from '@/lib/money';
import { summarizePairCredits } from '@/lib/outstanding';
import { groupPairCredits } from '@/lib/pair-credits';

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ filter?: string }>;
}) {
  const user = await getCurrentUser();

  if (!user) {
    redirect('/login');
  }

  const { filter: filterParam } = await searchParams;
  const filter: ActivityFilter =
    filterParam === 'owe' || filterParam === 'owed' || filterParam === 'paid' ? filterParam : 'all';

  const [profile, balances, pairs, activity, hasActivity, notices, expenseCount, creditRows] =
    await Promise.all([
      db.user.findUnique({
        where: { id: user.id },
        select: { currency: true },
      }),
      getBalances(user.id),
      getPairBalances(user.id),
      getActivity(user.id, filter),
      hasAnyActivity(user.id),
      listPendingNotices(user.email, user.id),
      db.expense.count({ where: { deletedAt: null, splits: { some: { userId: user.id } } } }),
      loadPairCredits(user.id),
    ]);

  const userCurrency = (profile?.currency ?? 'HKD') as Currency;
  const creditSummary = summarizePairCredits(user.id, creditRows);
  const credits = groupPairCredits(creditSummary);
  const settledPairs = await getCreditOnlyPairs(pairs, creditSummary);
  const net = balances.youAreOwed.minus(balances.youOwe);
  const allSquare = balances.youOwe.isZero() && balances.youAreOwed.isZero();
  const month = formatMonthYear(new Date());

  return (
    <div className="space-y-6">
      <PageHead
        eyebrow={`Personal ledger · ${month}`}
        title="Your tab, on the record."
        sub="Everything you owe and everything owed to you, in one place."
        meta={month}
        actions={
          hasActivity ? (
            <Button nativeButton={false} render={<Link href="/expenses/new?from=/dashboard" />}>
              New expense
            </Button>
          ) : undefined
        }
      />

      {notices.map((notice) =>
        notice.kind === 'group' ? (
          <GroupJoinedNotice
            key={notice.inviteId}
            groupName={notice.groupName}
            inviterName={notice.inviterName}
          />
        ) : (
          <FriendJoinedNotice key={notice.noticeId} friendName={notice.friendName} />
        ),
      )}

      {hasActivity ? (
        <>
          <BalanceStrip
            items={[
              {
                label: 'To collect',
                tone: 'hot',
                value: <Money amount={balances.youAreOwed} currency={userCurrency} />,
                detail: `from ${balances.owedCount} ${balances.owedCount === 1 ? 'person' : 'people'}`,
              },
              {
                label: 'You owe',
                value: <Money amount={balances.youOwe} currency={userCurrency} />,
                detail: `across ${balances.unsettledCount} open ${balances.unsettledCount === 1 ? 'item' : 'items'}`,
              },
              {
                label: 'Net position',
                value: <Money amount={net} currency={userCurrency} />,
                detail: allSquare ? 'All square.' : 'If everyone settles today',
              },
            ]}
          />
          {balances.unconvertedCurrencies.length > 0 && (
            <p className="text-[10.5px] text-ink-muted">
              Balances in {balances.unconvertedCurrencies.join(', ')} could not be converted to{' '}
              {userCurrency} and are excluded from these totals.
            </p>
          )}

          <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_296px]">
            <div>
              <SectionLine
                title="Recent expenses"
                action={
                  <Link
                    href="/expenses?view=feed"
                    className="font-mono text-[10px] tracking-[0.12em] text-cobalt uppercase underline-offset-4 hover:underline"
                  >
                    All {expenseCount} expenses →
                  </Link>
                }
              />
              <ActivityFeed
                items={activity}
                filter={filter}
                variant="dashboard"
                showFilters
                emptyAction={
                  <div className="flex flex-col items-center gap-2 sm:flex-row">
                    <Button nativeButton={false} render={<Link href="/expenses/new" />}>
                      New expense
                    </Button>
                    <Button
                      nativeButton={false}
                      render={<Link href="/settings" />}
                      variant="outline"
                    >
                      Invite friends
                    </Button>
                  </div>
                }
              />
            </div>

            {(pairs.length > 0 ||
              settledPairs.length > 0 ||
              balances.youOwe.gt(0) ||
              balances.youAreOwed.gt(0)) && (
              <aside className="flex flex-col gap-6">
                <TabHolders
                  pairs={pairs}
                  settledPairs={settledPairs}
                  currency={userCurrency}
                  credits={credits}
                />
                {balances.youOwe.gt(0) && (
                  <SettleUpCard
                    youOwe={formatMoney(balances.youOwe, userCurrency)}
                    unsettledCount={balances.unsettledCount}
                  />
                )}
                {balances.youAreOwed.gt(0) && (
                  <RemindCard
                    youAreOwed={formatMoney(balances.youAreOwed, userCurrency)}
                    owedCount={balances.owedCount}
                  />
                )}
              </aside>
            )}
          </div>
        </>
      ) : (
        <FirstRun
          label="expenses on record"
          title="No expenses yet."
          description="Add the first one and the ledger starts working — who paid, who shared, and what is still open."
          steps={[
            {
              title: 'Add the expense',
              detail: 'What it was, who paid, the total.',
            },
            {
              title: 'We do the split',
              detail: "Everyone's share, down to the cent.",
            },
            {
              title: 'Settle once',
              detail: 'One payment closes the tab.',
            },
          ]}
          actions={
            <>
              <Button nativeButton={false} render={<Link href="/expenses/new?from=/dashboard" />}>
                <span aria-hidden>+</span> Add expense
              </Button>
              <Button
                nativeButton={false}
                variant="link"
                className="px-0"
                render={<Link href="/people" />}
              >
                Invite the table
              </Button>
            </>
          }
        />
      )}
    </div>
  );
}
