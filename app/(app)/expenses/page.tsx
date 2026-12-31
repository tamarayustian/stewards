import Link from 'next/link';
import { redirect } from 'next/navigation';

import { ActivityFeed } from '@/components/activity-feed';
import { BalanceList } from '@/components/balance-list';
import { BalanceStrip } from '@/components/balance-strip';
import { ExpensesToolbar } from '@/components/expenses-toolbar';
import { FirstRun } from '@/components/first-run';
import { Money } from '@/components/money';
import { PageHead } from '@/components/page-head';
import { PillTabs } from '@/components/pill-tabs';
import { Button } from '@/components/ui/button';
import { getCurrentUser } from '@/lib/auth';
import { getCreditOnlyPairs, getPairOverview, loadPairCredits } from '@/lib/balances';
import { type Currency } from '@/lib/currencies';
import db from '@/lib/db';
import { getActivityPage, getBalances, hasAnyActivity } from '@/lib/expenses';
import { parseActivityFilter, parseExpenseGroup, parseExpenseQuery } from '@/lib/expense-search';
import { formatMonthYear } from '@/lib/dates';
import { summarizePairCredits } from '@/lib/outstanding';
import { groupPairCredits } from '@/lib/pair-credits';

const viewTabs = [
  { key: 'feed', label: 'Feed' },
  { key: 'people', label: 'By Person' },
];

export default async function ActivityPage({
  searchParams,
}: {
  searchParams: Promise<{
    view?: string;
    filter?: string | string[];
    q?: string | string[];
    group?: string | string[];
  }>;
}) {
  const user = await getCurrentUser();

  if (!user) {
    redirect('/login');
  }

  const params = await searchParams;
  const view: string = params.view === 'people' ? 'people' : 'feed';
  const q = parseExpenseQuery(params.q);
  const group = parseExpenseGroup(params.group);
  const filter = parseActivityFilter(params.filter);

  const [balances, profile, hasActivity] = await Promise.all([
    getBalances(user.id),
    db.user.findUnique({
      where: { id: user.id },
      select: { currency: true, fpsId: true, paymeLink: true },
    }),
    hasAnyActivity(user.id),
  ]);
  const currency = (profile?.currency ?? 'HKD') as Currency;
  const net = balances.youAreOwed.minus(balances.youOwe);

  const header = (
    <PageHead
      eyebrow={`Expenses · ${formatMonthYear(new Date())}`}
      title="Every expense, in order."
      sub="Newest first. Open, settled and everything between."
      actions={
        hasActivity ? (
          <Button nativeButton={false} render={<Link href="/expenses/new?from=/expenses" />}>
            <span aria-hidden="true">+</span> Split an expense
          </Button>
        ) : undefined
      }
    />
  );

  if (!hasActivity) {
    return (
      <div className="space-y-6">
        {header}
        <FirstRun
          label="expenses on this tab"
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
              <Button nativeButton={false} render={<Link href="/expenses/new?from=/expenses" />}>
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
      </div>
    );
  }

  const strip = (
    <>
      <BalanceStrip
        items={[
          {
            label: 'You owe',
            value: <Money amount={balances.youOwe} currency={currency} />,
            tone: 'hot',
          },
          {
            label: 'Owed to you',
            value: <Money amount={balances.youAreOwed} currency={currency} />,
          },
          { label: 'Net', value: <Money amount={net} currency={currency} /> },
        ]}
      />
      {balances.unconvertedCurrencies.length > 0 && (
        <p className="text-[10.5px] text-ink-muted">
          Balances in {balances.unconvertedCurrencies.join(', ')} could not be converted to{' '}
          {currency} and are excluded from these totals.
        </p>
      )}
    </>
  );

  const lens = (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <PillTabs
        variant="lens"
        searchParam="view"
        tabs={viewTabs}
        currentTab={view}
        className="mt-0"
      />
      <span className="eyebrow">{currency} · newest first</span>
    </div>
  );

  if (view === 'feed') {
    const {
      items,
      counts,
      total,
      group: resolvedGroup,
      groups,
    } = await getActivityPage(user.id, { q, group, filter });
    const hasScope = q.length > 0 || resolvedGroup !== 'all';

    return (
      <div className="space-y-6">
        {header}
        {strip}
        {lens}
        <ExpensesToolbar
          query={q}
          group={resolvedGroup}
          filter={filter}
          counts={counts}
          groups={groups}
          shown={items.length}
          total={total}
        />
        <ActivityFeed
          items={items}
          filter={filter}
          variant="expenses"
          showFilters={false}
          emptyTitle={hasScope ? 'No matches' : undefined}
          emptyMessage={hasScope ? 'No expenses match this search and filter.' : undefined}
          emptyAction={
            hasScope ? (
              <Button nativeButton={false} variant="outline" render={<Link href="/expenses" />}>
                Clear filters
              </Button>
            ) : undefined
          }
        />
      </div>
    );
  }

  const [{ pairs, details, reminders, viewerCurrency }, creditRows] = await Promise.all([
    getPairOverview(user.id),
    loadPairCredits(user.id),
  ]);
  const creditSummary = summarizePairCredits(user.id, creditRows);
  const credits = groupPairCredits(creditSummary);
  const settledPairs = await getCreditOnlyPairs(pairs, creditSummary);

  const rows = [...pairs, ...settledPairs].map((pair) => ({
    pair,
    detail: details.get(pair.counterparty.id) ?? null,
  }));

  return (
    <div className="space-y-6">
      {header}
      {strip}
      {lens}
      <BalanceList
        reminders={reminders}
        rows={rows}
        userCurrency={viewerCurrency}
        credits={credits}
        payment={{ fpsId: profile?.fpsId ?? null, paymeLink: profile?.paymeLink ?? null }}
      />
    </div>
  );
}
