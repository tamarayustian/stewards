import Link from 'next/link';

import { MarkRemindersReadButton } from '@/components/mark-reminders-read-button';
import { Money } from '@/components/money';
import { SectionLine } from '@/components/section-line';
import { type ReminderRow } from '@/lib/balances';
import { type Currency } from '@/lib/currencies';

export function RemindersInbox({
  reminders,
  userCurrency,
}: {
  reminders: ReminderRow[];
  userCurrency: Currency;
}) {
  if (reminders.length === 0) return null;

  return (
    <SectionLine title="Reminders" action={<MarkRemindersReadButton />}>
      <ul className="border-t border-line">
        {reminders.map((reminder) => (
          <li
            key={reminder.id}
            className="grid gap-2 border-b border-line py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-4"
          >
            <div className="min-w-0">
              <p className="text-[15px]">
                <span className="font-medium text-ink">{reminder.fromName}</span>{' '}
                <span className="text-body">
                  reminded you about <Money amount={reminder.amountOwed} currency={userCurrency} />{' '}
                  across {reminder.iOweCount} {reminder.iOweCount === 1 ? 'expense' : 'expenses'}.
                </span>
              </p>
              {!reminder.readAt && <p className="eyebrow mt-1 text-cobalt">Unread</p>}
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-4">
              {!reminder.readAt && <MarkRemindersReadButton fromId={reminder.fromId} />}
              <Link
                href={`/people/${reminder.fromId}`}
                className="text-[10px] font-medium uppercase tracking-[0.12em] text-cobalt underline underline-offset-4"
              >
                View breakdown
              </Link>
            </div>
          </li>
        ))}
      </ul>
    </SectionLine>
  );
}
