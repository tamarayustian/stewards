import Link from 'next/link';
import { redirect } from 'next/navigation';

import { cancelInvite } from '@/app/(app)/actions';
import { ActivityFeed } from '@/components/activity-feed';
import { BalanceStrip } from '@/components/balance-strip';
import { ConfirmAction } from '@/components/confirm-action';
import { CostShareValue } from '@/components/cost-share-value';
import { CounterpartyActions } from '@/components/counterparty-actions';
import { FirstRun } from '@/components/first-run';
import { GroupArchiveForm, GroupSettings } from '@/components/group-settings';
import { GroupPayments } from '@/components/group-payments';
import { GroupSettlementPlan } from '@/components/group-settlement-plan';
import { GroupSharePlan } from '@/components/group-share-plan';
import { GroupSharedLinks } from '@/components/group-shared-links';
import { MarkGroupTransferButton } from '@/components/group-transfer-button';
import { InviteMemberForm } from '@/components/invite-member-form';
import { MarkRemindersReadButton } from '@/components/mark-reminders-read-button';
import { Money } from '@/components/money';
import { PageHead } from '@/components/page-head';
import { PersonAvatar } from '@/components/person-avatar';
import { PersonLedgerView } from '@/components/person-ledger';
import { SectionLine } from '@/components/section-line';
import { StatePill } from '@/components/state-pill';
import { Button } from '@/components/ui/button';
import { getCurrentUser } from '@/lib/auth';
import { initials } from '@/lib/avatars';
import { getPairDetail } from '@/lib/balances';
import db from '@/lib/db';
import { formatExpenseDate } from '@/lib/expense-date';
import { getActivity, getGroup, listContacts } from '@/lib/expenses';
import { GroupContactPicker } from '@/components/group-contact-picker';
import type { GroupPlanView } from '@/lib/group-plan-share';

export default async function PersonDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ plan?: string }>;
}) {
  const [{ id }, query] = await Promise.all([params, searchParams]);

  const user = await getCurrentUser();

  if (!user) redirect('/login');

  // Resolve the group first: group pages never need pair detail or reminders,
  // so this avoids four wasted split queries and a full pair-balance scan.
  const group = await getGroup(id, user.id);

  if (group) {
    // Group simplification is net-based, so per-expense owe/owed filters do not
    // apply; the group page always shows its full expense history.
    const activity = await getActivity(user.id, 'all', 50, id);
    const balances = group.balances;
    const isArchived = group.archivedAt !== null;
    const planView: GroupPlanView =
      group.hasViewToggle && query.plan === 'native' ? 'native' : 'converted';
    const planRows = planView === 'converted' ? (group.convertedPlan ?? []) : group.nativePlan;
    const convertedUnavailable =
      planView === 'converted' && group.convertedPlan === null
        ? {
            reason: group.convertedPlanUnavailableReason ?? 'missing-rates',
            missingCurrencies: group.convertedPlanMissingCurrencies,
            nonSharedPaymentCurrencies: group.convertedPlanNonSharedPaymentCurrencies,
          }
        : null;
    const shareAction =
      group.expenseCount > 0 && (planView === 'native' || group.convertedPlan !== null) ? (
        <GroupSharePlan groupId={group.id} planView={planView} />
      ) : undefined;
    const memberIds = new Set(group.members.map((member) => member.id));
    const memberNames = new Map(group.members.map((member) => [member.id, member.name]));
    const invitedEmails = new Set(group.invites.map((invite) => invite.email.toLowerCase()));
    const addableContacts =
      group.viewerRole === 'owner' && !isArchived
        ? (await listContacts(user.id))
            .filter(
              (contact) =>
                !memberIds.has(contact.id) &&
                !(contact.email && invitedEmails.has(contact.email.toLowerCase())),
            )
            .map((contact) => ({
              id: contact.id,
              name: contact.name,
              isRegistered: contact.isRegistered,
            }))
        : [];

    return (
      <div className="space-y-8">
        <div>
          <Link
            href="/people"
            className="eyebrow inline-flex items-center gap-1 text-cobalt hover:underline"
          >
            ← Back to people
          </Link>
          <div className="mt-5 space-y-4">
            <span
              className="flex size-10 items-center justify-center rounded-[6px] bg-cobalt font-heading text-sm font-extrabold text-paper"
              aria-hidden
            >
              {initials(group.name)}
            </span>
            <PageHead
              eyebrow={`Group · ${group.name}${isArchived ? ' · archived' : ''}`}
              title={group.name}
              sub={`${group.members.length} member${group.members.length === 1 ? '' : 's'} · ${
                group.openTransferCount > 0
                  ? `${group.openTransferCount} open transfer${group.openTransferCount === 1 ? '' : 's'}`
                  : 'All square'
              }`}
              actions={
                <>
                  {group.viewerRole === 'owner' && (
                    <GroupSettings
                      groupId={group.id}
                      name={group.name}
                      archived={isArchived}
                      sharedCurrency={group.sharedCurrency}
                      hasActiveGroupPayments={group.payments.length > 0}
                      transferTargets={group.transferTargets}
                    />
                  )}
                  {!isArchived && (
                    <>
                      {group.viewerRole === 'owner' && (
                        <Button
                          variant="outline"
                          size="sm"
                          nativeButton={false}
                          render={<Link href="#invite" />}
                        >
                          Invite
                        </Button>
                      )}
                      <Button
                        size="sm"
                        nativeButton={false}
                        render={
                          <Link
                            href={`/expenses/new?groupId=${group.id}&from=/people/${group.id}`}
                          />
                        }
                      >
                        <span aria-hidden>+</span> Add expense
                      </Button>
                    </>
                  )}
                </>
              }
            />
          </div>
          {group.description && (
            <p className="mt-4 max-w-[64ch] text-[13px] leading-relaxed text-body">
              {group.description}
            </p>
          )}
          {isArchived && (
            <div className="mt-5 flex flex-wrap items-center justify-between gap-4 border-y border-line-strong bg-soft/60 px-4 py-3">
              <div className="min-w-0">
                <p className="eyebrow text-cobalt">Archived</p>
                <p className="mt-1 text-[12.5px] leading-relaxed text-body">
                  This group is archived. New expenses, invites and expense edits are paused; the
                  ledger stays visible and debts can still be settled.
                </p>
              </div>
              {group.viewerRole === 'owner' && (
                <GroupArchiveForm groupId={group.id} archived className="shrink-0" />
              )}
            </div>
          )}
        </div>

        <div className="flex items-start gap-2.5 border border-dashed border-line-strong bg-soft/40 px-4 py-3">
          <span aria-hidden className="text-[12px] text-cobalt">
            §
          </span>
          <p className="max-w-[70ch] text-[12px] leading-relaxed text-body">
            <span className="font-semibold text-ink">
              Balances are simplified across this group.
            </span>{' '}
            We reduce who pays whom to fewer transfers and never change anyone&apos;s total group
            balance. Original expense shares stay as recorded.
          </p>
        </div>

        <BalanceStrip
          items={[
            {
              label: 'Group total',
              value: <Money amount={balances.total} currency={group.sharedCurrency} />,
              detail: 'Every active expense',
            },
            {
              label: 'Owed to you',
              value: <Money amount={balances.owedToViewer} currency={group.sharedCurrency} />,
              detail: 'From the simplified plan',
            },
            {
              label: 'You owe',
              value: <Money amount={balances.viewerOwes} currency={group.sharedCurrency} />,
              detail: 'From the simplified plan',
              tone: 'hot',
            },
            {
              label: 'Your cost share',
              value: (
                <CostShareValue
                  share={group.memberCostShares.get(user.id)}
                  sharedCurrency={group.sharedCurrency}
                />
              ),
              detail: 'Your split of active expenses',
            },
          ]}
        />

        {balances.unavailableReason ? (
          <p className="mt-2 text-[10.5px] leading-relaxed text-ink-muted">
            {balances.unavailableReason === 'non-shared-payments'
              ? 'Group member balances are unavailable — recorded group payments are in another currency. Switch to the Native view for per-currency amounts.'
              : `Group member balances are unavailable — no conversion rate into ${group.sharedCurrency}${
                  balances.unconvertedCurrencies.length > 0
                    ? ` for ${balances.unconvertedCurrencies.join(', ')}`
                    : ''
                }. Group totals omit unconverted currencies. Switch to the Native view for per-currency amounts.`}
          </p>
        ) : balances.unconvertedCurrencies.length > 0 ? (
          <p className="mt-2 text-[10.5px] leading-relaxed text-ink-muted">
            Group totals and member nets omit {balances.unconvertedCurrencies.join(', ')} — no
            conversion rate into {group.sharedCurrency} was saved. Switch to the Native view for
            per-currency amounts.
          </p>
        ) : null}

        <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_300px]">
          <div className="space-y-10">
            <section>
              <SectionLine title="Members" meta={`${group.members.length} on the tab`} />
              <div className="hidden grid-cols-[minmax(0,1fr)_100px_140px_140px] gap-3 border-b border-line py-2 sm:grid">
                <span className="eyebrow">Person</span>
                <span className="eyebrow">Role</span>
                <span className="eyebrow text-right">Cost share</span>
                <span className="eyebrow text-right">Net position</span>
              </div>
              {group.members.map((member) => {
                const net = balances.memberNets.get(member.id);
                const costShare = group.memberCostShares.get(member.id);
                return (
                  <div
                    key={member.id}
                    className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 border-b border-line py-2.5 sm:grid-cols-[minmax(0,1fr)_100px_140px_140px]"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <PersonAvatar name={member.name} size="xs" />
                      <span className="truncate text-[15px] font-medium text-ink">
                        {member.name}
                      </span>
                      {member.role === 'owner' ? (
                        <span className="shrink-0 sm:hidden">
                          <StatePill tone="open">Owner</StatePill>
                        </span>
                      ) : null}
                    </div>
                    <span className="hidden items-center gap-2 sm:flex">
                      {member.role === 'owner' ? (
                        <StatePill tone="open">Owner</StatePill>
                      ) : (
                        <span className="text-[11px] text-ink-muted">Member</span>
                      )}
                      {member.id === user.id ? (
                        <span className="text-[10px] text-ink-muted">You</span>
                      ) : null}
                    </span>
                    <span className="text-right text-[13px] text-ink">
                      <span className="sr-only">Cost share: </span>
                      <CostShareValue share={costShare} sharedCurrency={group.sharedCurrency} />
                    </span>
                    <span
                      className={`text-right text-[13px] ${
                        net?.gt(0) ? 'text-sage' : net?.lt(0) ? 'text-rust' : 'text-ink-muted'
                      }`}
                    >
                      <span className="sr-only">Net position: </span>
                      {net?.gt(0) ? '+' : net?.lt(0) ? '−' : null}
                      {net && !net.isZero() ? (
                        <Money amount={net.abs()} currency={group.sharedCurrency} />
                      ) : (
                        '—'
                      )}
                    </span>
                  </div>
                );
              })}
              <p className="mt-3 text-[10.5px] leading-relaxed text-ink-muted">
                Positive means the group owes this member; negative means they owe the group.
              </p>
            </section>

            <section>
              <SectionLine
                title="Expenses"
                action={
                  group.expenseCount > 0 ? (
                    <Link href="/expenses" className="eyebrow text-cobalt hover:underline">
                      All expenses →
                    </Link>
                  ) : undefined
                }
              />
              {group.expenseCount === 0 ? (
                <FirstRun
                  compact
                  className="mt-3"
                  label="expenses in this group"
                  title="No expenses yet."
                  description="Add the first bill and the group ledger starts working — who paid, who shared, and what is still open."
                  actions={
                    !isArchived ? (
                      <Button
                        nativeButton={false}
                        render={
                          <Link
                            href={`/expenses/new?groupId=${group.id}&from=/people/${group.id}`}
                          />
                        }
                      >
                        <span aria-hidden>+</span> Add expense
                      </Button>
                    ) : undefined
                  }
                />
              ) : (
                <ActivityFeed
                  items={activity}
                  filter="all"
                  variant="group"
                  showFilters={false}
                  readOnly={isArchived}
                />
              )}
            </section>
          </div>

          <aside className="flex flex-col gap-8">
            <GroupSettlementPlan
              rows={planRows}
              view={planView}
              hasViewToggle={group.hasViewToggle}
              convertedUnavailable={convertedUnavailable}
              groupId={group.id}
              viewerId={user.id}
              sharedCurrency={group.sharedCurrency}
              shareAction={shareAction}
            />

            {group.sharedPlanLinks.length > 0 ? (
              <GroupSharedLinks groupId={group.id} links={group.sharedPlanLinks} />
            ) : null}

            <GroupPayments payments={group.payments} names={memberNames} viewerId={user.id} />

            <section className="border-t-2 border-ink pt-3">
              <h2 className="eyebrow text-cobalt">The group</h2>
              <dl className="mt-3 divide-y divide-line">
                <div className="flex items-baseline justify-between py-2">
                  <dt className="text-[11px] text-ink-muted">Members</dt>
                  <dd className="num text-[13px]">{group.members.length}</dd>
                </div>
                <div className="flex items-baseline justify-between py-2">
                  <dt className="text-[11px] text-ink-muted">Open transfers</dt>
                  <dd className="num text-[13px]">{group.openTransferCount}</dd>
                </div>
                <div className="flex items-baseline justify-between py-2">
                  <dt className="text-[11px] text-ink-muted">Shared currency</dt>
                  <dd className="num text-[13px]">{group.sharedCurrency}</dd>
                </div>
              </dl>
            </section>

            {group.viewerRole === 'owner' && (
              <section id="invite" className="scroll-mt-6 border-t-2 border-ink pt-3">
                <h2 className="eyebrow text-cobalt">Invite</h2>
                {isArchived ? (
                  <p className="mt-3 text-[12px] leading-relaxed text-body">
                    Invites are paused while this group is archived. Unarchive it to invite someone.
                  </p>
                ) : (
                  <>
                    {addableContacts.length > 0 && (
                      <div className="mt-4">
                        <GroupContactPicker groupId={group.id} contacts={addableContacts} />
                      </div>
                    )}
                    <div className="mt-4">
                      <InviteMemberForm groupId={group.id} />
                    </div>
                  </>
                )}
                {group.invites.length > 0 && (
                  <ul className="mt-4 divide-y divide-line border-t border-line">
                    {group.invites.map((invite) => {
                      const isJoined = invite.status === 'joined';
                      return (
                        <li
                          key={invite.id}
                          className="flex items-center justify-between gap-3 py-3"
                        >
                          <div className="min-w-0">
                            <p className="truncate text-[13px] font-medium text-ink">
                              {invite.email}
                            </p>
                            <p className="text-[10.5px] text-ink-muted">
                              Invited by {invite.inviterName}
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            <StatePill tone={isJoined ? 'settled' : 'pending'}>
                              {isJoined ? 'Joined' : 'Pending'}
                            </StatePill>
                            {!isJoined && !isArchived && (
                              <ConfirmAction
                                action={cancelInvite}
                                fields={[
                                  { name: 'inviteId', value: invite.id },
                                  { name: 'groupId', value: group.id },
                                ]}
                                title="Cancel invite"
                                description="Cancel this invite? The person won't be able to join the group."
                                confirmLabel="Cancel invite"
                                pendingLabel="Cancelling…"
                                successMessage="Invite cancelled"
                                cancelLabel="Keep invite"
                                trigger={
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="h-7 px-2 text-rust"
                                  >
                                    Cancel
                                  </Button>
                                }
                              />
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
                <p className="mt-3 text-[10.5px] leading-relaxed text-ink-muted">
                  Pending invites stay visible to members until the address joins.
                </p>
              </section>
            )}
          </aside>
        </div>
      </div>
    );
  }

  const detail = await getPairDetail(user.id, id);

  if (detail) {
    // Reminders only surface when the viewer still owes this person on a
    // non-zero net balance, so one count against this sender replaces the
    // full pair-balance scan listReminders() used to run here.
    const showReminders = detail.amountIOwe.gt(0) && !detail.net.isZero();
    const unreadCount = showReminders
      ? await db.reminder.count({ where: { toId: user.id, fromId: id, readAt: null } })
      : 0;

    const unreadFromThem = unreadCount > 0;
    const { counterparty } = detail;
    const viewerPayment = await db.user.findUnique({
      where: { id: user.id },
      select: { fpsId: true, paymeLink: true },
    });
    const payment = {
      fpsId: viewerPayment?.fpsId ?? null,
      paymeLink: viewerPayment?.paymeLink ?? null,
    };
    // The ledger already resolved the viewer's home currency; don't ask again.
    const userCurrency = detail.ledger.viewerCurrency;

    const firstShared = detail.ledger.firstDate;
    const lastActivity = detail.ledger.lastDate;
    const conversionUnavailable =
      detail.conversionUnavailable || detail.ledger.conversionUnavailable;
    const position = conversionUnavailable
      ? 'Rate unavailable'
      : detail.net.gt(0)
        ? 'They owe you'
        : detail.net.isZero()
          ? 'All settled'
          : 'You owe';

    return (
      <div className="mx-auto w-full max-w-[1240px]">
        <Link
          href="/people"
          className="eyebrow inline-flex items-center gap-1 text-cobalt hover:underline"
        >
          ← Back to people
        </Link>

        <div className="mt-4">
          <PageHead
            eyebrow="Direct + groups · member"
            title={counterparty.name}
            sub={firstShared ? `Since ${formatExpenseDate(firstShared)}` : undefined}
            actions={
              <CounterpartyActions
                hasOwedToMe={detail.amountOwedToMe.gt(0)}
                counterparty={detail.counterparty}
                items={detail.items}
                viewerCurrency={userCurrency}
                payment={payment}
              >
                {unreadFromThem && <MarkRemindersReadButton fromId={counterparty.id} />}
              </CounterpartyActions>
            }
          />
        </div>

        {detail.amountOwedToMe.gt(0) && !payment.fpsId && !payment.paymeLink && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border border-dashed border-line-strong bg-soft/40 px-4 py-3">
            <p className="max-w-[60ch] text-[12px] leading-relaxed text-body">
              <span className="font-semibold text-ink">
                Add a way for {counterparty.name} to pay you.
              </span>{' '}
              FPS or PayMe, attached to every reminder you send.
            </p>
            <Button
              variant="outline"
              size="sm"
              nativeButton={false}
              render={<Link href="/settings#payment" />}
            >
              Add payment details
            </Button>
          </div>
        )}

        <div className="mt-6">
          <BalanceStrip
            items={[
              {
                label: position,
                value: conversionUnavailable ? (
                  <span className="text-[13px] text-ink-muted">Rate unavailable</span>
                ) : (
                  <Money amount={detail.net.abs()} currency={userCurrency} />
                ),
                detail: `${detail.items.length} open ${detail.items.length === 1 ? 'item' : 'items'}`,
                tone: detail.net.lt(0) ? 'hot' : 'default',
              },
              {
                label: 'Last activity',
                value: lastActivity ? formatExpenseDate(lastActivity) : '—',
                detail: lastActivity ? 'Most recent ledger activity' : 'No ledger activity yet',
              },
              {
                label: 'Settled together',
                value: <Money amount={detail.ledger.settledTogether} currency={userCurrency} />,
                detail: detail.ledger.settledTogether.isZero()
                  ? 'Nothing cleared yet'
                  : 'Cleared between you',
              },
            ]}
          />
        </div>

        {detail.groupBalances.length > 0 && (
          <section className="mt-8">
            <SectionLine title="From groups" meta={`${detail.groupBalances.length} simplified`} />
            <div className="mt-3 space-y-3">
              {detail.groupBalances.map((row) => {
                const theyOweMe = row.direction === 'theyOweMe';
                const debtorId = theyOweMe ? counterparty.id : user.id;
                const creditorId = theyOweMe ? user.id : counterparty.id;
                return (
                  <div
                    key={`${row.groupId}-${row.currency}-${row.direction}`}
                    className="border border-line bg-paper px-4 py-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <Link
                          href={`/people/${row.groupId}`}
                          className="font-heading text-[15px] font-bold tracking-[-0.02em] underline decoration-line-strong underline-offset-4 hover:opacity-70"
                        >
                          {row.groupName}
                        </Link>
                        <p className="mt-1 text-[12px] text-body">
                          {theyOweMe
                            ? `${counterparty.name} owes you via the simplified group plan.`
                            : `You owe ${counterparty.name} via the simplified group plan.`}
                        </p>
                      </div>
                      <StatePill tone="pending">Group</StatePill>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
                      <p className="text-[13px]">
                        <span className="font-medium">{theyOweMe ? counterparty.name : 'You'}</span>{' '}
                        <span aria-hidden className="text-ink-muted">
                          →
                        </span>{' '}
                        <span className="font-medium">{theyOweMe ? 'You' : counterparty.name}</span>
                        <span className="ml-2">
                          <Money amount={row.amount} currency={row.currency} />
                        </span>
                        <span className="ml-1.5 font-mono text-[9px] tracking-[0.08em] text-ink-muted uppercase">
                          {row.currency}
                        </span>
                      </p>
                      <div className="flex flex-wrap items-center gap-3">
                        <Link
                          href={`/people/${row.groupId}`}
                          className="text-[10px] font-medium tracking-[0.12em] text-cobalt uppercase underline-offset-4 hover:underline"
                        >
                          Open group →
                        </Link>
                        {row.settleable && (
                          <MarkGroupTransferButton
                            groupId={row.groupId}
                            debtorId={debtorId}
                            creditorId={creditorId}
                            currency={row.currency}
                            label={theyOweMe ? 'Mark received' : 'Mark paid'}
                            title={
                              theyOweMe
                                ? 'Mark this group transfer as received'
                                : 'Mark this group transfer as paid'
                            }
                          />
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
            <p className="mt-3 text-[10.5px] leading-relaxed text-ink-muted">
              These transfers come from each group&apos;s simplified plan. Group expenses are not
              settled separately.
            </p>
          </section>
        )}

        <section className="mt-8">
          <SectionLine
            title="Direct expenses"
            meta={`${detail.ledger.openRows.length} open · ${detail.ledger.closedRows.length} settled`}
          />
          <div className="mt-3">
            <PersonLedgerView
              ledger={detail.ledger}
              counterpartyId={counterparty.id}
              counterpartyName={counterparty.name}
              viewerCurrency={userCurrency}
            />
          </div>
        </section>
      </div>
    );
  }

  redirect('/people');
}
