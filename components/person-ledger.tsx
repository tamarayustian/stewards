import { MarkReceivedButton, SettleExpenseButton } from '@/components/settle-expense-button';
import { Money } from '@/components/money';
import { StatePill } from '@/components/state-pill';
import { type Currency } from '@/lib/currencies';
import { formatExpenseDate } from '@/lib/expense-date';
import { type PersonLedger, type PersonLedgerExpenseRow } from '@/lib/person-ledger';
import { cn } from '@/lib/utils';

const ledgerGrid =
  'min-[1360px]:grid-cols-[74px_minmax(0,1fr)_88px_88px_96px_66px_150px] min-[1360px]:items-center min-[1360px]:gap-3';

function Balance({
  value,
  currency,
}: {
  value: PersonLedgerExpenseRow['balance'];
  currency: Currency;
}) {
  const tone = value.gt(0) ? 'text-sage' : value.lt(0) ? 'text-rust' : 'text-ink-muted';
  return (
    <span className={cn('num whitespace-nowrap text-[12px]', tone)}>
      {value.gt(0) ? '+' : value.lt(0) ? '−' : null}
      <Money amount={value.abs()} currency={currency} />
    </span>
  );
}

function ExpenseRow({
  row,
  counterpartyId,
  viewerCurrency,
}: {
  row: PersonLedgerExpenseRow;
  counterpartyId: string;
  viewerCurrency: Currency;
}) {
  const paidLabel = row.direction === 'theyOweMe' ? 'You paid' : 'They paid';

  return (
    <div
      className={cn(
        'grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1.5 border-b border-line py-3',
        ledgerGrid,
      )}
    >
      <span className="num hidden text-[11px] text-ink-muted min-[1360px]:block">
        {formatExpenseDate(row.date)}
      </span>

      <div className="min-w-0">
        <p className="break-words text-[15px] font-medium text-ink">{row.note ?? 'Expense'}</p>
        <p className="text-[10.5px] text-ink-muted">
          <span className="min-[1360px]:hidden">{formatExpenseDate(row.date)} · </span>
          {paidLabel}
          {' · total '}
          <Money amount={row.total} currency={row.currency} />
        </p>
        <p className="text-[10.5px] min-[1360px]:hidden">
          <span className="text-ink-muted">Balance </span>
          <Balance value={row.balance} currency={viewerCurrency} />
        </p>
      </div>

      <Money
        amount={row.total}
        currency={row.currency}
        className="hidden text-[13px] min-[1360px]:block"
      />

      <Money
        amount={row.amount}
        currency={row.currency}
        className="justify-self-end text-[13px] min-[1360px]:justify-self-start"
      />

      <span className="hidden min-[1360px]:block">
        <Balance value={row.balance} currency={viewerCurrency} />
      </span>

      <StatePill
        tone={row.open ? 'open' : 'settled'}
        className="col-start-2 justify-self-end min-[1360px]:col-start-auto min-[1360px]:justify-self-start"
      />

      {row.open ? (
        <div className="col-span-full flex min-[1360px]:col-span-1 min-[1360px]:justify-end">
          {row.direction === 'theyOweMe' ? (
            <MarkReceivedButton expenseId={row.expenseId} splitUserId={counterpartyId} />
          ) : (
            <SettleExpenseButton expenseId={row.expenseId} />
          )}
        </div>
      ) : (
        <span className="hidden min-[1360px]:block" aria-hidden />
      )}
    </div>
  );
}

/**
 * The pair ledger: live shares and credits above the divider, cleared shares
 * below it. Every row's balance comes from `buildPersonLedger`; this component
 * only lays it out, so the money math stays testable without a browser.
 */
export function PersonLedgerView({
  ledger,
  counterpartyId,
  counterpartyName,
  viewerCurrency,
}: {
  ledger: PersonLedger;
  counterpartyId: string;
  counterpartyName: string;
  viewerCurrency: Currency;
}) {
  return (
    <section>
      <div
        className={cn(
          'hidden grid-cols-[74px_minmax(0,1fr)_88px_88px_96px_66px_150px] items-center gap-3 border-b border-line py-2 min-[1360px]:grid',
        )}
      >
        {['Date', 'Expense', 'Total', 'Share', 'Balance', 'State', 'Action'].map((heading) => (
          <span key={heading} className="eyebrow">
            {heading}
          </span>
        ))}
      </div>

      {ledger.openRows.length === 0 ? (
        <div className="border-y border-line px-4 py-10 text-center">
          <p className="eyebrow">No entries</p>
          <p className="mt-1 text-[13px] text-body">Nothing to settle.</p>
        </div>
      ) : (
        ledger.openRows.map((row) =>
          row.kind === 'expense' ? (
            <ExpenseRow
              key={row.id}
              row={row}
              counterpartyId={counterpartyId}
              viewerCurrency={viewerCurrency}
            />
          ) : (
            <div
              key={row.id}
              className={cn(
                'grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1.5 border-b border-line py-3',
                ledgerGrid,
              )}
            >
              <span className="num hidden text-[11px] text-ink-muted min-[1360px]:block">
                {formatExpenseDate(row.date)}
              </span>

              <div className="min-w-0">
                <p className="text-[15px] font-medium text-ink">Credit</p>
                <p className="text-[10.5px] text-ink-muted">
                  <span className="min-[1360px]:hidden">{formatExpenseDate(row.date)} · </span>
                  {row.inViewersFavor ? 'You paid ahead' : `${counterpartyName} paid ahead`}
                  {' · no open share needed it'}
                </p>
              </div>

              <span className="hidden text-[13px] text-ink-muted min-[1360px]:block">—</span>

              <Money
                amount={row.amount}
                currency={row.currency}
                className="justify-self-end text-[13px] min-[1360px]:justify-self-start"
              />

              <span className="hidden text-[13px] text-ink-muted min-[1360px]:block">—</span>

              <StatePill
                tone="credit"
                className="col-start-2 justify-self-end min-[1360px]:col-start-auto min-[1360px]:justify-self-start"
              />

              <span className="hidden min-[1360px]:block" aria-hidden />
            </div>
          ),
        )
      )}

      {ledger.closedRows.length > 0 && (
        <>
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-line py-3">
            <span className="eyebrow text-ink">Closed expenses</span>
            <span className="text-[10px] text-ink-muted">
              {ledger.closedRows.length} settled · read-only
            </span>
          </div>
          {ledger.closedRows.map((row) => (
            <ExpenseRow
              key={row.id}
              row={row}
              counterpartyId={counterpartyId}
              viewerCurrency={viewerCurrency}
            />
          ))}
        </>
      )}

      <p className="mt-3 max-w-[64ch] text-[10.5px] leading-relaxed text-ink-muted">
        Balance is in {viewerCurrency}, newest first. Payments clear the oldest share first, so
        reading down walks the pair position back in time. Credit is money already sent that no open
        share needed.
        {ledger.conversionUnavailable
          ? ' Some amounts in other currencies could not be converted and are excluded from the running balance.'
          : null}
      </p>
    </section>
  );
}
