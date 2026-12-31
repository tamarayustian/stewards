import type { ReactNode } from 'react';

import { MarkGroupTransferButton } from '@/components/group-transfer-button';
import { Money } from '@/components/money';
import { SectionLine } from '@/components/section-line';
import { convertCents, type GroupCurrencyRate } from '@/lib/group-currency';
import type { GroupSettlementPlanRow } from '@/lib/group-settlement-plan';

function convertedCents(
  amountCents: number,
  currency: string,
  sharedCurrency: string,
  rates: Record<string, GroupCurrencyRate | null>,
): number | null {
  if (currency === sharedCurrency) return null;
  const entry = rates[currency];
  if (!entry || entry.toCurrency !== sharedCurrency) return null;
  try {
    return convertCents(amountCents, entry.rate);
  } catch {
    return null;
  }
}

/**
 * Simplified group plan: fewer transfers, same total balances. Only the viewer's
 * own rows are actionable; other members' rows stay read-only here.
 */
export function GroupSettlementPlan({
  rows,
  groupId,
  viewerId,
  sharedCurrency,
  rates,
  shareAction,
}: {
  rows: GroupSettlementPlanRow[];
  groupId: string;
  viewerId: string;
  sharedCurrency: string;
  rates: Record<string, GroupCurrencyRate | null>;
  shareAction?: ReactNode;
}) {
  const hasMissingConversion = rows.some(
    (row) =>
      row.currency !== sharedCurrency &&
      convertedCents(row.amountCents, row.currency, sharedCurrency, rates) === null,
  );
  const hasConvertedRow = rows.some(
    (row) => convertedCents(row.amountCents, row.currency, sharedCurrency, rates) !== null,
  );

  return (
    <SectionLine
      title="Settlement plan"
      meta={rows.length > 0 ? `${rows.length} transfer${rows.length === 1 ? '' : 's'}` : 'Square'}
      action={shareAction}
    >
      {rows.length > 0 ? (
        <div className="border-t border-line">
          {rows.map((row) => {
            const isDebtor = row.debtorId === viewerId;
            const isCreditor = row.creditorId === viewerId;
            const converted = convertedCents(row.amountCents, row.currency, sharedCurrency, rates);
            return (
              <div
                key={`${row.debtorId}-${row.creditorId}-${row.currency}`}
                className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-2 border-b border-line py-2.5"
              >
                <p className="flex min-w-0 items-center gap-1.5 text-[13px] text-ink">
                  <span className="truncate font-medium">{row.debtorName}</span>
                  <span aria-hidden className="shrink-0 text-ink-muted">
                    →
                  </span>
                  <span className="truncate">{row.creditorName}</span>
                </p>
                <div className="flex shrink-0 items-center gap-2">
                  <p className="text-right text-[12.5px] text-ink">
                    <Money amount={row.amountCents / 100} currency={row.currency} />
                    <span className="ml-1.5 font-mono text-[9px] tracking-[0.08em] text-ink-muted uppercase">
                      {row.currency}
                    </span>
                    {converted !== null ? (
                      <span className="block text-[10.5px] text-ink-muted">
                        ≈ <Money amount={converted / 100} currency={sharedCurrency} />
                      </span>
                    ) : null}
                  </p>
                  {isDebtor && (
                    <MarkGroupTransferButton
                      groupId={groupId}
                      debtorId={row.debtorId}
                      creditorId={row.creditorId}
                      currency={row.currency}
                      label="Mark paid"
                      title="Mark this group transfer as paid"
                    />
                  )}
                  {isCreditor && (
                    <MarkGroupTransferButton
                      groupId={groupId}
                      debtorId={row.debtorId}
                      creditorId={row.creditorId}
                      currency={row.currency}
                      label="Mark received"
                      title="Mark this group transfer as received"
                    />
                  )}
                  {!isDebtor && !isCreditor && (
                    <span className="text-[10px] text-ink-muted">Not your transfer</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="border-y border-line py-4 text-[12.5px] text-body">
          Everyone&apos;s square — nothing to send.
        </p>
      )}
      <p className="mt-3 text-[10.5px] leading-relaxed text-ink-muted">
        Simplified plan: fewer transfers, same total balances. Original expense shares stay as
        recorded.
      </p>
      {hasConvertedRow ? (
        <p className="mt-1 text-[10.5px] leading-relaxed text-ink-muted">
          Approximate equivalents in {sharedCurrency} use rates saved for this group.
        </p>
      ) : null}
      {hasMissingConversion ? (
        <p className="mt-1 text-[10.5px] leading-relaxed text-ink-muted">
          Some rows show native amounts only — no conversion rate into {sharedCurrency} was saved.
        </p>
      ) : null}
    </SectionLine>
  );
}
