import Link from 'next/link';
import { redirect } from 'next/navigation';

import { deleteGroup, removeContact } from '@/app/(app)/actions';
import { BalanceStrip } from '@/components/balance-strip';
import { ConfirmAction } from '@/components/confirm-action';
import { FirstRun } from '@/components/first-run';
import { GroupForm } from '@/components/group-form';
import { InviteFriend } from '@/components/invite-friend';
import { Money } from '@/components/money';
import { PageHead } from '@/components/page-head';
import { PairCreditLines } from '@/components/pair-credit-lines';
import { PeopleForm } from '@/components/people-form';
import { PeopleSearch } from '@/components/people-search';
import { PersonAvatar } from '@/components/person-avatar';
import { RemindersInbox } from '@/components/reminders-inbox';
import { SectionLine } from '@/components/section-line';
import { StatePill } from '@/components/state-pill';
import { Button } from '@/components/ui/button';
import { getCurrentUser } from '@/lib/auth';
import { getPairOverview, loadPairCredits } from '@/lib/balances';
import { formatMonthYear } from '@/lib/dates';
import { getBalances, listContacts, listGroups } from '@/lib/expenses';
import { summarizePairCredits } from '@/lib/outstanding';
import { groupPairCredits } from '@/lib/pair-credits';
import db from '@/lib/db';

export default async function GroupsPage() {
  const user = await getCurrentUser();

  if (!user) {
    redirect('/login');
  }

  const [groups, contacts, balances, profile, pairOverview, creditRows] = await Promise.all([
    listGroups(user.id),
    listContacts(user.id),
    getBalances(user.id),
    db.user.findUnique({ where: { id: user.id }, select: { currency: true } }),
    getPairOverview(user.id),
    loadPairCredits(user.id),
  ]);

  const currency = profile?.currency ?? 'HKD';
  const pairById = new Map(pairOverview.pairs.map((pair) => [pair.counterparty.id, pair]));
  const credits = groupPairCredits(summarizePairCredits(user.id, creditRows));

  if (groups.length === 0 && contacts.length === 0) {
    return (
      <div>
        <PageHead
          eyebrow={`People · ${formatMonthYear(new Date())}`}
          title="The people on the tab."
          sub="Groups and people you split expenses with."
          meta={`${currency} · base`}
          actions={<GroupForm defaultCurrency={currency} />}
        />

        <FirstRun
          className="mt-7"
          label="contacts on the books"
          title="No contacts yet."
          description="Add the first person and the tab starts working — who paid, who shared, and what is still open."
          steps={[
            { title: 'Add a name', detail: 'Email is optional.' },
            { title: 'Add an expense', detail: 'Pick who shared it.' },
            { title: 'Settle up', detail: 'One honest number.' },
          ]}
          note="No account needed. They can settle from a link."
          actions={
            <div className="grid w-full gap-6 sm:grid-cols-2 min-[980px]:max-w-[620px]">
              <PeopleForm />
              <div>
                <p className="eyebrow">Invite to join</p>
                <div className="mt-3">
                  <InviteFriend bare />
                </div>
              </div>
              <div className="sm:col-span-2">
                <PeopleSearch />
              </div>
            </div>
          }
        />
      </div>
    );
  }

  return (
    <div>
      <PageHead
        eyebrow={`People · ${formatMonthYear(new Date())}`}
        title="The people on the tab."
        sub="Groups and people you split expenses with."
        meta={`${currency} · base`}
        actions={<GroupForm defaultCurrency={currency} />}
      />

      <BalanceStrip
        className="mt-7"
        items={[
          {
            label: 'They owe you',
            tone: 'hot',
            value: <Money amount={balances.youAreOwed} currency={currency} />,
            detail: 'Across direct shares + simplified groups',
          },
          {
            label: 'You owe',
            value: <Money amount={balances.youOwe} currency={currency} />,
            detail: 'Direct + simplified group transfers',
          },
        ]}
      />
      {balances.unconvertedCurrencies.length > 0 && (
        <p className="mt-2 text-[10.5px] text-ink-muted">
          Balances in {balances.unconvertedCurrencies.join(', ')} could not be converted to{' '}
          {currency} and are excluded from these totals.
        </p>
      )}

      <div className="mt-8 grid gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0">
          <RemindersInbox
            reminders={pairOverview.reminders}
            userCurrency={pairOverview.viewerCurrency}
          />

          <SectionLine
            title="Groups"
            meta={`${groups.length} ${groups.length === 1 ? 'group' : 'groups'}`}
            className={pairOverview.reminders.length > 0 ? 'mt-8' : undefined}
          >
            {groups.length > 0 ? (
              <div>
                {groups.map((group) => (
                  <div
                    key={group.id}
                    className="flex flex-wrap items-center justify-between gap-3 border-b border-line py-3"
                  >
                    <Link href={`/people/${group.id}`} className="min-w-0 flex-1 hover:opacity-70">
                      <p className="truncate font-heading text-[15px] font-bold tracking-[-0.02em]">
                        {group.name}
                      </p>
                      <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[10.5px] text-ink-muted">
                        <span>
                          {group.memberCount} {group.memberCount === 1 ? 'member' : 'members'}
                          {' · '}
                          {group.openTransferCount > 0
                            ? `${group.openTransferCount} open transfer${group.openTransferCount === 1 ? '' : 's'}`
                            : 'All square'}
                        </span>
                        {group.archived && <StatePill tone="settled">Archived</StatePill>}
                      </p>
                    </Link>
                    <div className="flex shrink-0 items-center gap-2">
                      <Link
                        href={`/people/${group.id}`}
                        className="text-[10px] font-medium tracking-[0.12em] text-cobalt uppercase underline-offset-4 hover:underline"
                      >
                        Open group
                      </Link>
                      {group.viewerRole === 'owner' ? (
                        <>
                          {group.openTransferCount > 0 && (
                            <span
                              className="hidden text-[10.5px] text-ink-muted sm:inline"
                              title="Settle up before deleting this group."
                            >
                              Settle up before deleting this group.
                            </span>
                          )}
                          <ConfirmAction
                            action={deleteGroup}
                            fields={[{ name: 'groupId', value: group.id }]}
                            title="Delete this group?"
                            description="The group and its expenses will be hidden from everyone."
                            confirmLabel="Delete"
                            pendingLabel="Deleting…"
                            successMessage="Group deleted"
                            trigger={
                              <Button
                                variant="destructive"
                                size="sm"
                                disabled={group.openTransferCount > 0 || group.archived}
                                aria-disabled={group.openTransferCount > 0 || group.archived}
                                title={
                                  group.archived
                                    ? 'Unarchive this group to delete it.'
                                    : group.openTransferCount > 0
                                      ? 'Settle up before deleting this group.'
                                      : undefined
                                }
                              >
                                Delete
                              </Button>
                            }
                          />
                        </>
                      ) : (
                        <span
                          className="text-[10px] tracking-[0.12em] text-ink-muted uppercase"
                          title="Only the group owner can delete this group."
                        >
                          Member
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="border-b border-line px-4 py-10 text-center">
                <p className="eyebrow">No groups yet</p>
                <p className="mt-2 text-[13px] text-body">
                  Create a group to start splitting expenses.
                </p>
              </div>
            )}
          </SectionLine>

          <SectionLine title="People" meta={`${contacts.length} on file`} className="mt-8">
            {contacts.length > 0 ? (
              <div>
                <div className="hidden border-b border-line py-2 text-[8.5px] tracking-[0.16em] text-ink-muted uppercase sm:grid sm:grid-cols-[minmax(0,1fr)_100px_150px_auto] sm:items-center sm:gap-3">
                  <span>Person</span>
                  <span>Relationship</span>
                  <span>Balance</span>
                  <span className="sr-only">Action</span>
                </div>
                {contacts.map((contact) => {
                  const pair = pairById.get(contact.id);
                  const balance = pair && !pair.net.isZero() ? pair.net : null;
                  const conversionUnavailable = pair?.conversionUnavailable ?? false;
                  const hasBalance = Boolean(balance) || conversionUnavailable;
                  const contactCredits = credits[contact.id] ?? [];

                  return (
                    <div
                      key={contact.id}
                      className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 border-b border-line py-3 sm:grid-cols-[minmax(0,1fr)_100px_150px_auto] sm:gap-3"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <PersonAvatar name={contact.name} size="sm" />
                        <div className="min-w-0">
                          <p className="truncate text-[14px] font-medium">{contact.name}</p>
                          <p className="truncate text-[10.5px] text-ink-muted">
                            {contact.isRegistered ? contact.email : 'No account yet'}
                          </p>
                          <PairCreditLines credits={contactCredits} />
                        </div>
                      </div>
                      <span className="hidden text-[10.5px] text-ink-muted sm:block">
                        {contact.isRegistered ? 'Registered' : 'Contact'}
                      </span>
                      <div className="col-start-1 row-start-2 min-w-0 sm:col-start-auto sm:row-start-auto sm:text-right">
                        {conversionUnavailable ? (
                          <p className="text-[10.5px] text-ink-muted">Rate unavailable</p>
                        ) : balance ? (
                          <p className="text-[13px]">
                            <span className="mr-1.5 text-[10px] tracking-[0.08em] text-ink-muted uppercase">
                              {balance.gt(0) ? 'Owes you' : 'You owe'}
                            </span>{' '}
                            <Money
                              amount={balance.abs()}
                              currency={currency}
                              className={balance.gt(0) ? 'text-sage' : 'text-rust'}
                            />
                          </p>
                        ) : (
                          <p className="text-[10.5px] text-ink-muted">Settled</p>
                        )}
                      </div>
                      <div className="col-start-2 row-start-1 flex shrink-0 items-center gap-3 sm:col-start-auto sm:row-start-auto">
                        {(hasBalance || contactCredits.length > 0) && (
                          <Link
                            href={`/people/${contact.id}`}
                            aria-label={`Open ${contact.name}'s balance`}
                            className="text-[10px] font-medium tracking-[0.12em] text-cobalt uppercase underline-offset-4 hover:underline"
                          >
                            Open
                          </Link>
                        )}
                        <ConfirmAction
                          action={removeContact}
                          fields={[{ name: 'contactId', value: contact.id }]}
                          title={`Remove ${contact.name}?`}
                          description="They'll stop appearing when you add new expenses. Past expenses stay as they are."
                          confirmLabel="Remove"
                          pendingLabel="Removing…"
                          successMessage="Contact removed"
                          trigger={
                            <Button variant="ghost" size="sm" className="text-ink-muted">
                              Remove
                            </Button>
                          }
                        />
                      </div>
                    </div>
                  );
                })}
                <p className="mt-3 text-[10.5px] leading-relaxed text-ink-muted">
                  Pair totals include simplified group balances. Direct credits stay separate and
                  direct expenses keep per-share settlement controls.
                </p>
              </div>
            ) : (
              <div className="border-b border-line px-4 py-10 text-center">
                <p className="eyebrow">No people yet</p>
                <p className="mt-2 text-[13px] text-body">
                  Add people you actually split money with — they&apos;ll show up here and in the
                  expense form.
                </p>
              </div>
            )}
          </SectionLine>
        </div>

        <aside className="flex min-w-0 flex-col gap-7">
          <section className="border-t-2 border-ink pt-4">
            <PeopleForm />
          </section>
          <section className="border-t border-line pt-5">
            <PeopleSearch />
          </section>
          <section className="border-t border-line pt-5">
            <InviteFriend />
          </section>
        </aside>
      </div>
    </div>
  );
}
