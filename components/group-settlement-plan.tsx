import type { ReactNode } from 'react';

import { MarkGroupTransferButton } from '@/components/group-transfer-button';
import { Money } from '@/components/money';
import { PillTabs } from '@/components/pill-tabs';
import { SectionLine } from '@/components/section-line';
import type { GroupPlanView } from '@/lib/group-plan-share';
import type { GroupSettlementPlanRow } from '@/lib/group-ledger';

function unavailableNote(
  sharedCurrency: string,
  reason: 'missing-rates' | 'non-shared-payments',
  missingCurrencies: string[],
  nonSharedPaymentCurrencies: string[],
): string {
  if (reason === 'non-shared-payments') {
    return `Converted plan unavailable — recorded group payments are in ${nonSharedPaymentCurrencies.join(', ')} instead of ${sharedCurrency}.`;
  }
  return `Converted plan unavailable — no conversion rate into ${sharedCurrency} for ${missingCurrencies.join(', ')}.`;
}

/**
 * Simplified group plan. The converted view is canonical and actionable in the
 * shared currency; the native view is a read-only per-currency reference.
 */
export function GroupSettlementPlan({
  rows,
  view,
  hasViewToggle,
  convertedUnavailable,
  groupId,
  viewerId,
  sharedCurrency,
  shareAction,
}: {
  rows: GroupSettlementPlanRow[];
  view: GroupPlanView;
  hasViewToggle: boolean;
  convertedUnavailable?: {
    reason: 'missing-rates' | 'non-shared-payments';
    missingCurrencies: string[];
    nonSharedPaymentCurrencies: string[];
  } | null;
  groupId: string;
  viewerId: string;
  sharedCurrency: string;
  shareAction?: ReactNode;
}) {
  const viewToggle = hasViewToggle ? (
    <PillTabs
      searchParam="plan"
      currentTab={view}
      className="mt-0"
      tabs={[
        { key: 'converted', label: 'Converted' },
        { key: 'native', label: 'Native' },
      ]}
    />
  ) : null;
  const action =
    viewToggle || shareAction ? (
      <div className="flex flex-wrap items-center gap-2">
        {viewToggle}
        {shareAction}
      </div>
    ) : undefined;

  return (
    <SectionLine
      title="Settlement plan"
      meta={
        convertedUnavailable
          ? 'Unavailable'
          : rows.length > 0
            ? `${rows.length} transfer${rows.length === 1 ? '' : 's'}`
            : 'Square'
      }
      action={action}
    >
      {convertedUnavailable ? (
        <p className="border-y border-line py-4 text-[12.5px] leading-relaxed text-body">
          {unavailableNote(
            sharedCurrency,
            convertedUnavailable.reason,
            convertedUnavailable.missingCurrencies,
            convertedUnavailable.nonSharedPaymentCurrencies,
          )}{' '}
          Switch to the Native view for the per-currency breakdown.
        </p>
      ) : rows.length > 0 ? (
        <div className="border-t border-line">
          {rows.map((row) => {
            const isDebtor = row.debtorId === viewerId;
            const isCreditor = row.creditorId === viewerId;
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
                  </p>
                  {view === 'converted' &&
                    (isDebtor ? (
                      <MarkGroupTransferButton
                        groupId={groupId}
                        debtorId={row.debtorId}
                        creditorId={row.creditorId}
                        currency={sharedCurrency}
                        label="Mark paid"
                        title="Mark this group transfer as paid"
                      />
                    ) : isCreditor ? (
                      <MarkGroupTransferButton
                        groupId={groupId}
                        debtorId={row.debtorId}
                        creditorId={row.creditorId}
                        currency={sharedCurrency}
                        label="Mark received"
                        title="Mark this group transfer as received"
                      />
                    ) : (
                      <MarkGroupTransferButton
                        groupId={groupId}
                        debtorId={row.debtorId}
                        creditorId={row.creditorId}
                        currency={sharedCurrency}
                        label="Record payment"
                        title="Record this group transfer as paid"
                      />
                    ))}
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
      {view === 'native' ? (
        <p className="mt-3 text-[10.5px] leading-relaxed text-ink-muted">
          Reference breakdown — settle in the converted view.
        </p>
      ) : (
        <>
          <p className="mt-3 text-[10.5px] leading-relaxed text-ink-muted">
            Simplified plan: fewer transfers, same total balances. Original expense shares stay as
            recorded.
          </p>
          {convertedUnavailable ? null : (
            <p className="mt-1 text-[10.5px] leading-relaxed text-ink-muted">
              Transfers are in {sharedCurrency}.
            </p>
          )}
        </>
      )}
    </SectionLine>
  );
}
