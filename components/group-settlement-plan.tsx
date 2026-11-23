import { Money } from '@/components/money';
import { SectionLine } from '@/components/section-line';
import type { GroupSettlementPlanRow } from '@/lib/group-settlement-plan';

/**
 * Read-only: the plan explains who would pay whom. Payments are recorded from a
 * person's ledger or the dashboard, never here, so there is no submit control.
 */
export function GroupSettlementPlan({ rows }: { rows: GroupSettlementPlanRow[] }) {
  return (
    <SectionLine
      title="Settlement plan"
      meta={rows.length > 0 ? `${rows.length} transfer${rows.length === 1 ? '' : 's'}` : 'Square'}
    >
      {rows.length > 0 ? (
        <div className="border-t border-line">
          {rows.map((row) => (
            <div
              key={`${row.debtorId}-${row.creditorId}-${row.currency}`}
              className="flex items-baseline justify-between gap-3 border-b border-line py-2.5"
            >
              <p className="flex min-w-0 items-center gap-1.5 text-[13px] text-ink">
                <span className="truncate font-medium">{row.debtorName}</span>
                <span aria-hidden className="shrink-0 text-ink-muted">
                  →
                </span>
                <span className="truncate">{row.creditorName}</span>
              </p>
              <p className="shrink-0 text-right text-[12.5px] text-ink">
                <Money amount={row.amountCents / 100} currency={row.currency} />
                <span className="ml-1.5 font-mono text-[9px] tracking-[0.08em] text-ink-muted uppercase">
                  {row.currency}
                </span>
              </p>
            </div>
          ))}
        </div>
      ) : (
        <p className="border-y border-line py-4 text-[12.5px] text-body">
          No open shares — the group is square.
        </p>
      )}
      <p className="mt-3 text-[10.5px] leading-relaxed text-ink-muted">
        Read-only. Record a payment from a person or the dashboard.
      </p>
    </SectionLine>
  );
}
