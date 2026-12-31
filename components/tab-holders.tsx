import Link from 'next/link';

import { Money } from '@/components/money';
import { PairCreditLines } from '@/components/pair-credit-lines';
import { PersonAvatar } from '@/components/person-avatar';
import { SectionLine } from '@/components/section-line';
import { type PairSummary } from '@/lib/balance-math';
import { type Currency } from '@/lib/currencies';
import { type PairCreditGroups } from '@/lib/pair-credits';

// Read-only companion to the balance table: who is holding the tab, and the
// single move that clears each open pair. Settling stays with the cards below
// and on `/people` — nothing here writes.
export function TabHolders({
  pairs,
  settledPairs,
  currency,
  credits,
}: {
  pairs: PairSummary[];
  settledPairs: PairSummary[];
  currency: Currency;
  credits: PairCreditGroups;
}) {
  if (pairs.length === 0 && settledPairs.length === 0) return null;

  const rows = pairs.map((pair) => ({
    id: pair.counterparty.id,
    name: pair.counterparty.name,
    theyOwe: pair.net.gt(0),
    amount: pair.net.abs(),
    unavailable: pair.conversionUnavailable,
    credits: credits[pair.counterparty.id] ?? [],
  }));

  const settledRows = settledPairs.map((pair) => ({
    id: pair.counterparty.id,
    name: pair.counterparty.name,
    credits: credits[pair.counterparty.id] ?? [],
  }));

  return (
    <SectionLine
      title="Who holds the tab"
      meta="Open balances & credit"
      action={
        <Link
          href="/people"
          className="font-mono text-[10px] uppercase tracking-[0.12em] text-cobalt underline-offset-4 hover:underline"
        >
          People →
        </Link>
      }
    >
      {rows.length > 0 && (
        <ul className="border-t border-line">
          {rows.map((row) => (
            <li key={row.id} className="flex items-center gap-2.5 border-b border-line py-2.5">
              <PersonAvatar name={row.name} size="sm" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14px] font-medium text-ink">{row.name}</p>
                <p className="text-[10.5px] text-ink-muted">
                  {row.unavailable ? 'rate unavailable' : row.theyOwe ? 'owes you' : 'you owe'}
                </p>
                <PairCreditLines credits={row.credits} />
              </div>
              {row.unavailable ? (
                <span className="shrink-0 text-[11px] text-ink-muted">Rate unavailable</span>
              ) : (
                <Money
                  amount={row.amount}
                  currency={currency}
                  className="shrink-0 text-[14px] text-ink"
                />
              )}
            </li>
          ))}
        </ul>
      )}

      {rows.length > 0 && (
        <div className="mt-4">
          <p className="eyebrow text-cobalt">Settlement moves</p>
          <ul className="mt-2 space-y-1.5">
            {rows.map((row) => (
              <li key={row.id} className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 truncate text-[13px] text-body">
                  {row.unavailable
                    ? row.name
                    : row.theyOwe
                      ? `${row.name} → you`
                      : `You → ${row.name}`}
                </span>
                {row.unavailable ? (
                  <span className="shrink-0 text-[11px] text-ink-muted">Rate unavailable</span>
                ) : (
                  <Money
                    amount={row.amount}
                    currency={currency}
                    className="shrink-0 text-[13px] text-ink"
                  />
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {settledRows.length > 0 && (
        <div className="mt-4">
          <p className="eyebrow text-cobalt">Settled accounts</p>
          <ul className={rows.length === 0 ? 'mt-2 border-t border-line' : 'mt-2'}>
            {settledRows.map((row) => (
              <li key={row.id} className="border-b border-line py-2.5">
                <Link
                  href={`/people/${row.id}`}
                  className="flex items-center gap-2.5 hover:opacity-70"
                >
                  <PersonAvatar name={row.name} size="sm" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[14px] font-medium text-ink">{row.name}</p>
                    <PairCreditLines credits={row.credits} />
                  </div>
                  <span className="shrink-0 text-[10px] font-medium tracking-[0.12em] text-cobalt uppercase">
                    Details
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </SectionLine>
  );
}
