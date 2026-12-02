import { Money } from '@/components/money';
import { type PairCreditLine } from '@/lib/pair-credits';
import { cn } from '@/lib/utils';

/**
 * The compact credit read-out shared by "Who holds the tab" and the By Person
 * list. One line per currency and direction, never converted and never folded
 * into the pair net shown next to it.
 */
export function PairCreditLines({
  credits,
  className,
}: {
  credits: PairCreditLine[];
  className?: string;
}) {
  if (credits.length === 0) return null;

  return (
    <ul className={cn('mt-0.5 space-y-0.5', className)}>
      {credits.map((credit) => (
        <li
          key={`${credit.currency}-${credit.inViewersFavor ? 'mine' : 'theirs'}`}
          className="flex flex-wrap items-baseline gap-x-1 text-[10.5px] text-ink-muted"
        >
          <span>Credit</span>
          <Money
            amount={credit.amount}
            currency={credit.currency}
            className="text-[11px] text-ink"
          />
          <span>· {credit.inViewersFavor ? 'yours' : 'theirs'}</span>
        </li>
      ))}
    </ul>
  );
}
