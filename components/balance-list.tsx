import Link from 'next/link';

import { CounterpartyActions } from '@/components/counterparty-actions';
import { Money } from '@/components/money';
import { PairCreditLines } from '@/components/pair-credit-lines';
import { PersonAvatar } from '@/components/person-avatar';
import { RemindersInbox } from '@/components/reminders-inbox';
import { SectionLine } from '@/components/section-line';
import { StatePill } from '@/components/state-pill';
import { type PairSummary, type PairDetail } from '@/lib/balance-math';
import { type Currency } from '@/lib/currencies';
import { type ReminderRow } from '@/lib/balances';
import { type PairCreditGroups } from '@/lib/pair-credits';
import { NO_PAYMENT_DETAILS, type PaymentDetails } from '@/lib/payments';

export function BalanceList({
  reminders,
  rows,
  userCurrency,
  credits,
  payment = NO_PAYMENT_DETAILS,
}: {
  reminders: ReminderRow[];
  rows: { pair: PairSummary; detail: PairDetail | null }[];
  userCurrency: Currency;
  credits: PairCreditGroups;
  payment?: PaymentDetails;
}) {
  return (
    <>
      <RemindersInbox reminders={reminders} userCurrency={userCurrency} />

      <SectionLine title="People">
        {rows.length === 0 ? (
          <div className="border-y border-line px-4 py-10 text-center">
            <p className="eyebrow">Nothing here</p>
            <p className="mt-2 text-[13px] text-ink-muted">No balances or credits yet.</p>
          </div>
        ) : (
          <>
            <div className="hidden grid-cols-[minmax(0,1.45fr)_104px_110px_250px] items-center gap-3 border-b border-line py-2 lg:grid">
              {['Person', 'Direction', 'Net', 'Action'].map((label) => (
                <span key={label} className="eyebrow">
                  {label}
                </span>
              ))}
            </div>
            <ul className="border-b border-line">
              {rows.map(({ pair, detail }) => {
                const { counterparty } = pair;
                const pairCredits = credits[counterparty.id] ?? [];
                return (
                  <li
                    key={counterparty.id}
                    className="grid gap-3 border-b border-line py-3 last:border-b-0 lg:grid-cols-[minmax(0,1.45fr)_104px_110px_250px] lg:items-center"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <PersonAvatar name={counterparty.name} size="sm" />
                      <div className="min-w-0">
                        <p className="truncate text-[15px] font-medium text-ink">
                          {counterparty.name}
                        </p>
                        <p className="text-[10.5px] text-ink-muted">
                          {counterparty.isRegistered ? 'Registered contact' : 'Direct'}
                        </p>
                        <PairCreditLines credits={pairCredits} className="flex flex-wrap gap-x-2" />
                      </div>
                    </div>
                    <div>
                      <StatePill
                        tone={
                          pair.conversionUnavailable
                            ? 'part'
                            : pair.net.isZero()
                              ? 'settled'
                              : pair.net.gt(0)
                                ? 'open'
                                : 'part'
                        }
                      >
                        {pair.conversionUnavailable
                          ? 'Rate unavailable'
                          : pair.net.isZero()
                            ? 'Settled'
                            : pair.net.gt(0)
                              ? 'Owes you'
                              : 'You owe'}
                      </StatePill>
                    </div>
                    <div className="lg:text-right">
                      {pair.conversionUnavailable ? (
                        <span className="text-[11px] text-ink-muted">Rate unavailable</span>
                      ) : pair.net.isZero() ? (
                        <span className="text-[13px] text-ink-muted">—</span>
                      ) : (
                        <Money
                          amount={pair.net.abs()}
                          currency={userCurrency}
                          className="text-[14.5px] text-ink"
                        />
                      )}
                    </div>
                    <div className="flex flex-col items-start gap-1.5 lg:items-end">
                      <div className="flex flex-wrap items-center gap-2">
                        <CounterpartyActions
                          hasOwedToMe={pair.amountOwedToMe.gt(0) && !!detail}
                          counterparty={pair.counterparty}
                          items={detail?.items ?? []}
                          viewerCurrency={userCurrency}
                          payment={payment}
                        />
                        <Link
                          href={`/people/${counterparty.id}`}
                          className="text-[10px] font-medium uppercase tracking-[0.12em] text-cobalt underline underline-offset-4"
                        >
                          Details
                        </Link>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
            <p className="mt-3 text-[10.5px] leading-relaxed text-ink-muted">
              Pair totals include simplified group balances. Direct credits stay separate and direct
              expenses keep per-share settlement controls.
            </p>
          </>
        )}
      </SectionLine>
    </>
  );
}
