import { deleteSettlement } from '@/app/(app)/actions';
import { ConfirmAction } from '@/components/confirm-action';
import { Money } from '@/components/money';
import { SectionLine } from '@/components/section-line';
import { Button } from '@/components/ui/button';
import { formatExpenseDate } from '@/lib/expense-date';
import type { GroupLedgerPaymentRow } from '@/lib/group-ledger-queries';

/** Recorded group-level payments with a reversal path for mistakes. */
export function GroupPayments({
  payments,
  names,
  viewerId,
}: {
  payments: readonly GroupLedgerPaymentRow[];
  names: ReadonlyMap<string, string>;
  viewerId: string;
}) {
  if (payments.length === 0) return null;

  const nameOf = (id: string) => names.get(id) ?? 'Unknown member';

  return (
    <SectionLine title="Recorded payments" meta={`${payments.length}`}>
      <div className="border-t border-line">
        {payments.map((payment) => {
          const canUndo =
            payment.fromUserId === viewerId ||
            payment.toUserId === viewerId ||
            payment.createdById === viewerId;
          return (
            <div
              key={payment.id}
              className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-2.5"
            >
              <p className="min-w-0 text-[12.5px] text-ink">
                <span className="font-medium">{nameOf(payment.fromUserId)}</span>
                <span aria-hidden className="mx-1.5 text-ink-muted">
                  →
                </span>
                <span>{nameOf(payment.toUserId)}</span>
                <span className="ml-2 text-[10.5px] text-ink-muted">
                  {formatExpenseDate(payment.occurredAt)}
                </span>
                {payment.createdById &&
                  payment.createdById !== payment.fromUserId &&
                  payment.createdById !== payment.toUserId && (
                    <span className="ml-2 text-[10.5px] text-ink-muted">
                      · recorded by {nameOf(payment.createdById)}
                    </span>
                  )}
              </p>
              <div className="flex shrink-0 items-center gap-2">
                <Money
                  amount={payment.amount}
                  currency={payment.currency}
                  className="text-[12.5px]"
                />
                {canUndo && (
                  <ConfirmAction
                    action={deleteSettlement}
                    fields={[{ name: 'settlementId', value: payment.id }]}
                    title="Undo this payment?"
                    description="This removes the recorded group payment. The settlement plan re-simplifies immediately."
                    confirmLabel="Undo"
                    pendingLabel="Undoing…"
                    successMessage="Payment removed"
                    cancelLabel="Keep payment"
                    trigger={
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-[10px] text-ink-muted hover:text-ink"
                      >
                        Undo
                      </Button>
                    }
                  />
                )}
              </div>
            </div>
          );
        })}
      </div>
      <p className="mt-3 text-[10.5px] leading-relaxed text-ink-muted">
        Group payments are face-value transfers. Undo soft-deletes the payment and the plan
        re-simplifies immediately.
      </p>
    </SectionLine>
  );
}
