'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { deleteExpense } from '@/app/(app)/actions';
import { ConfirmAction } from '@/components/confirm-action';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

export function ExpenseRowMenu({ expenseId }: { expenseId: string }) {
  const pathname = usePathname();
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="text-ink-muted hover:text-ink"
            title="Expense actions"
            aria-label="Expense actions"
          >
            <span aria-hidden="true" className="text-lg leading-none">
              ⋯
            </span>
          </Button>
        }
      />
      <PopoverContent align="end" className="w-44 p-1">
        <Link
          href={`/expenses/${expenseId}/edit?from=${encodeURIComponent(pathname)}`}
          className="block rounded-[4px] px-2.5 py-2 text-[12.5px] text-body transition-colors hover:bg-soft hover:text-ink"
        >
          Edit expense
        </Link>
        <div className="my-1 h-px bg-line" />
        <ConfirmAction
          action={deleteExpense}
          fields={[{ name: 'expenseId', value: expenseId }]}
          title="Delete this expense?"
          description="The expense and its splits will be hidden from you and everyone else."
          confirmLabel="Delete"
          pendingLabel="Deleting…"
          successMessage="Expense deleted"
          trigger={
            <button
              type="button"
              className="flex w-full items-center rounded-[4px] px-2.5 py-2 text-left text-[12.5px] text-rust transition-colors hover:bg-rust/5"
            >
              Delete expense
            </button>
          }
        />
      </PopoverContent>
    </Popover>
  );
}
