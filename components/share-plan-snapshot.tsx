import { CostShareValue } from '@/components/cost-share-value';
import { Money } from '@/components/money';
import { SectionLine } from '@/components/section-line';
import { formatExpenseDate } from '@/lib/expense-date';
import { computeSnapshotMemberCostShares } from '@/lib/group-cost-share';
import { formatShareDateTime, type GroupPlanShareSnapshot } from '@/lib/group-plan-share';

function isNativeSnapshot(snapshot: GroupPlanShareSnapshot): boolean {
  return snapshot.version === 2 && snapshot.planView === 'native';
}

function snapshotViewLabel(snapshot: GroupPlanShareSnapshot): string {
  if (snapshot.version !== 2) return 'Shared plan';
  return snapshot.planView === 'native' ? 'Native view' : 'Converted view';
}

function missingConversionCurrencies(snapshot: GroupPlanShareSnapshot): string[] {
  if (isNativeSnapshot(snapshot)) return [];
  const missing = new Set<string>();
  for (const row of snapshot.plan) {
    if (row.currency !== snapshot.sharedCurrency && row.convertedCents === null) {
      missing.add(row.currency);
    }
  }
  return [...missing].sort();
}

export function SharePlanSnapshot({ snapshot }: { snapshot: GroupPlanShareSnapshot }) {
  const isNativeView = isNativeSnapshot(snapshot);
  const viewLabel = snapshotViewLabel(snapshot);
  const missing = missingConversionCurrencies(snapshot);
  const receiverNames = [...new Set(snapshot.receiverTotals.map((total) => total.name))];
  const costShares = computeSnapshotMemberCostShares(snapshot);

  return (
    <article className="space-y-10 text-ink">
      <header>
        <p className="eyebrow text-cobalt">Shared snapshot · read-only</p>
        <h1 className="mt-2 font-heading text-[clamp(30px,4vw,44px)] leading-[1] font-extrabold tracking-[-0.04em]">
          {snapshot.groupName}
        </h1>
        <p className="mt-3 text-[12.5px] leading-relaxed text-body">
          Shared {formatShareDateTime(snapshot.sharedAt)} · link expires in 3 days (
          {formatShareDateTime(snapshot.expiresAt)}).
        </p>
        <p className="mt-1 text-[12.5px] leading-relaxed text-ink-muted">
          This is a frozen snapshot, not a live ledger. It will not update if expenses or payments
          change later.
        </p>
      </header>

      <SectionLine
        title="Settlement plan"
        meta={`${viewLabel} · ${
          snapshot.plan.length > 0
            ? `${snapshot.plan.length} transfer${snapshot.plan.length === 1 ? '' : 's'}`
            : 'Square'
        }`}
      >
        {snapshot.plan.length > 0 ? (
          <ul className="border-t border-line">
            {snapshot.plan.map((row, index) => (
              <li
                key={`${row.debtorName}-${row.creditorName}-${row.currency}-${index}`}
                className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-line py-2.5"
              >
                <p className="flex min-w-0 items-center gap-1.5 text-[13px]">
                  <span className="truncate font-medium">{row.debtorName}</span>
                  <span aria-hidden className="shrink-0 text-ink-muted">
                    →
                  </span>
                  <span className="truncate">{row.creditorName}</span>
                </p>
                <p className="text-right text-[12.5px]">
                  <Money amount={row.amountCents / 100} currency={row.currency} />
                  <span className="ml-1.5 font-mono text-[9px] tracking-[0.08em] text-ink-muted uppercase">
                    {row.currency}
                  </span>
                  {row.currency !== snapshot.sharedCurrency && row.convertedCents !== null ? (
                    <span className="block text-[10.5px] text-ink-muted">
                      ≈{' '}
                      <Money amount={row.convertedCents / 100} currency={snapshot.sharedCurrency} />
                    </span>
                  ) : null}
                </p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="border-y border-line py-4 text-[12.5px] text-body">
            Everyone&apos;s square — nothing to send.
          </p>
        )}
      </SectionLine>

      {isNativeView ? (
        snapshot.receiverTotals.length > 0 ? (
          <SectionLine title="Totals to receive" meta="Native currencies">
            <ul className="border-t border-line">
              {receiverNames.map((name) => {
                const totals = snapshot.receiverTotals.filter((total) => total.name === name);
                return (
                  <li
                    key={name}
                    className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-line py-2.5 text-[12.5px]"
                  >
                    <span className="font-medium">{name}</span>
                    <span className="text-right">
                      {totals.map((total, index) => (
                        <span key={`${total.currency}-${index}`}>
                          {index > 0 ? ' + ' : null}
                          <Money amount={total.amountCents / 100} currency={total.currency} />
                        </span>
                      ))}
                    </span>
                  </li>
                );
              })}
            </ul>
          </SectionLine>
        ) : null
      ) : snapshot.receiverConvertedTotals.length > 0 ? (
        <SectionLine title="Totals to receive" meta={`Shared currency: ${snapshot.sharedCurrency}`}>
          <ul className="border-t border-line">
            {snapshot.receiverConvertedTotals.map((converted) => {
              const totals = snapshot.receiverTotals.filter(
                (total) => total.name === converted.name,
              );
              const hasForeign = totals.some((total) => total.currency !== snapshot.sharedCurrency);
              return (
                <li
                  key={converted.name}
                  className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-line py-2.5 text-[12.5px]"
                >
                  <span className="font-medium">{converted.name}</span>
                  <span className="text-right">
                    {totals.map((total, index) => (
                      <span key={`${total.currency}-${index}`}>
                        {index > 0 ? ' + ' : null}
                        <Money amount={total.amountCents / 100} currency={total.currency} />
                      </span>
                    ))}
                    {hasForeign ? (
                      <span className="block text-[10.5px] text-ink-muted">
                        {converted.convertedCents !== null ? (
                          <>
                            ≈{' '}
                            <Money
                              amount={converted.convertedCents / 100}
                              currency={snapshot.sharedCurrency}
                            />
                          </>
                        ) : (
                          'Converted total unavailable'
                        )}
                      </span>
                    ) : null}
                  </span>
                </li>
              );
            })}
          </ul>
        </SectionLine>
      ) : null}

      <SectionLine
        title={`Cost share as of ${formatExpenseDate(new Date(snapshot.sharedAt))}`}
        meta={`Shared currency: ${snapshot.sharedCurrency}`}
      >
        <ul className="border-t border-line">
          {snapshot.members.map((member) => (
            <li
              key={member.name}
              className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-line py-2.5 text-[12.5px]"
            >
              <span className="font-medium">{member.name}</span>
              <CostShareValue
                share={costShares.get(member.name)}
                sharedCurrency={snapshot.sharedCurrency}
                className="text-right"
              />
            </li>
          ))}
        </ul>
        <p className="mt-3 text-[10.5px] leading-relaxed text-ink-muted">
          Each person&apos;s recorded share of the group&apos;s expenses, including the payer&apos;s
          own share.
        </p>
      </SectionLine>

      <SectionLine
        title="Expenses"
        meta={`${snapshot.expenses.length} expense${snapshot.expenses.length === 1 ? '' : 's'}`}
      >
        {snapshot.expenses.length > 0 ? (
          <ul className="space-y-3">
            {snapshot.expenses.map((expense, index) => (
              <li
                key={`${expense.occurredAt}-${expense.paidByName}-${index}`}
                className="border border-line bg-paper px-4 py-3"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <h3 className="text-[13.5px] font-medium text-ink">
                    {expense.note?.trim() || 'Expense'}
                  </h3>
                  <p className="text-[11px] text-ink-muted">
                    {formatExpenseDate(new Date(expense.occurredAt))}
                  </p>
                </div>
                <p className="mt-1 text-[12px] text-body">
                  Paid by <span className="font-medium text-ink">{expense.paidByName}</span> ·{' '}
                  <Money amount={expense.amountCents / 100} currency={expense.currency} />
                  <span className="ml-1.5 font-mono text-[9px] tracking-[0.08em] text-ink-muted uppercase">
                    {expense.currency}
                  </span>
                </p>
                <div className="mt-3 border-t border-line pt-2">
                  <p className="eyebrow text-[8.5px]">Recorded shares</p>
                  <ul className="mt-1.5 space-y-1">
                    {expense.splits.map((split, splitIndex) => (
                      <li
                        key={`${split.name}-${splitIndex}`}
                        className="flex items-baseline justify-between gap-3 text-[12px]"
                      >
                        <span className="truncate text-body">{split.name}</span>
                        <Money amount={split.amountCents / 100} currency={expense.currency} />
                      </li>
                    ))}
                  </ul>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="border-y border-line py-4 text-[12.5px] text-body">
            No expenses in this snapshot.
          </p>
        )}
      </SectionLine>

      <footer className="border-t border-line pt-4 text-[10.5px] leading-relaxed text-ink-muted">
        {isNativeView ? (
          <p>Native view — original per-currency amounts, without conversion.</p>
        ) : snapshot.version === 2 ? (
          <p>
            Converted view — amounts use rates saved for this group when the snapshot was shared.
          </p>
        ) : (
          <p>
            Converted amounts are approximate, based on rates saved for this group when the snapshot
            was shared.
          </p>
        )}
        {missing.length > 0 ? (
          <p className="mt-1">
            No conversion rate into {snapshot.sharedCurrency} was saved for {missing.join(', ')};
            native amounts are shown for {missing.length === 1 ? 'it' : 'them'}.
          </p>
        ) : null}
        <p className="mt-1">
          Shares show each person&apos;s recorded portion of the bill, including the payer&apos;s
          own share.
        </p>
      </footer>
    </article>
  );
}
