import { Money } from '@/components/money';
import type { MemberCostShare } from '@/lib/group-cost-share';
import { cn } from '@/lib/utils';

/**
 * Renders a member's cost share in the group's shared currency. Currencies
 * without a stored conversion rate stay native so incompatible amounts are
 * never summed.
 */
export function CostShareValue({
  share,
  sharedCurrency,
  className,
}: {
  share: MemberCostShare | undefined;
  sharedCurrency: string;
  className?: string;
}) {
  if (!share) return <span className={className}>—</span>;

  const hasUnconverted = share.unconvertedCurrencies.length > 0;
  const showShared = !hasUnconverted || share.sharedCents !== 0;
  const unconverted = share.unconvertedCurrencies
    .map((currency) => ({ currency, cents: share.nativeCents.get(currency) ?? 0 }))
    .filter((item) => item.cents !== 0);

  return (
    <span className={cn('inline-flex flex-col items-end gap-0.5', className)}>
      {showShared ? <Money amount={share.sharedCents / 100} currency={sharedCurrency} /> : null}
      {unconverted.map(({ currency, cents }) => (
        <span key={currency} className={showShared ? 'text-[10.5px] text-ink-muted' : undefined}>
          <Money amount={cents / 100} currency={currency} />
          <span className="ml-1 font-mono text-[9px] tracking-[0.08em] text-ink-muted uppercase">
            {currency}
          </span>
        </span>
      ))}
      {hasUnconverted ? (
        <span className="text-[10px] text-ink-muted">Conversion unavailable</span>
      ) : null}
    </span>
  );
}
