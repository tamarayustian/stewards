import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

export type FirstRunStep = {
  title: string;
  detail: string;
};

/**
 * The zero state every screen shares: one honest figure on the left, the
 * explanation of how the ledger starts on the right. `compact` keeps the same
 * voice as a single strip for places where the ledger already has context
 * around it (a group with no expenses yet).
 */
export function FirstRun({
  label,
  title,
  description,
  actions,
  eyebrow = 'The first entry',
  steps,
  note = "One bill. Everyone's share. One honest number.",
  compact = false,
  className,
}: {
  label: ReactNode;
  title: string;
  description: ReactNode;
  actions?: ReactNode;
  eyebrow?: ReactNode;
  steps?: FirstRunStep[];
  note?: ReactNode;
  compact?: boolean;
  className?: string;
}) {
  if (compact) {
    return (
      <div className={cn('border-t-2 border-ink bg-white', className)}>
        <div className="flex flex-col gap-5 border-b border-line py-6 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-start gap-5">
            <span
              className="font-heading text-[54px] leading-[0.78] font-extrabold tracking-[-0.06em] text-cobalt tabular-nums"
              aria-hidden
            >
              0
            </span>
            <div className="min-w-0">
              <p className="font-mono text-[9px] tracking-[0.12em] text-ink-muted uppercase">
                {label}
              </p>
              <h2 className="mt-2 font-heading text-[clamp(22px,2.4vw,28px)] leading-none font-extrabold tracking-[-0.04em] text-ink">
                {title}
              </h2>
              <p className="mt-2 max-w-[52ch] text-[12.5px] leading-relaxed text-body">
                {description}
              </p>
            </div>
          </div>
          {actions ? (
            <div className="flex shrink-0 flex-wrap items-center gap-4">{actions}</div>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <section
      className={cn('border-t-2 border-b border-ink bg-white', className)}
      aria-label={title}
    >
      <div className="grid min-[980px]:min-h-[430px] min-[980px]:grid-cols-[minmax(0,1.35fr)_minmax(250px,0.65fr)]">
        <div className="px-5 pt-8 pb-8 min-[980px]:border-r min-[980px]:border-line min-[980px]:py-[34px] min-[980px]:pr-[42px] min-[980px]:pl-0">
          <div className="flex flex-col">
            <span
              className="font-heading text-[84px] leading-[0.78] font-extrabold tracking-[-0.06em] text-cobalt tabular-nums"
              aria-hidden
            >
              0
            </span>
            <p className="mt-2 font-mono text-[9px] tracking-[0.12em] text-ink-muted uppercase">
              {label}
            </p>
          </div>
          <h2 className="mt-6 font-heading text-[clamp(30px,3.2vw,40px)] leading-[0.98] font-extrabold tracking-[-0.04em] text-ink">
            {title}
          </h2>
          <p className="mt-3 max-w-[50ch] text-[13px] leading-[1.65] text-body">{description}</p>
          {actions ? <div className="mt-6 flex flex-wrap items-center gap-5">{actions}</div> : null}
        </div>

        <aside className="flex flex-col border-t border-line px-5 pt-6 pb-8 min-[980px]:border-t-0 min-[980px]:py-[34px] min-[980px]:pr-0 min-[980px]:pl-9">
          {eyebrow ? <p className="eyebrow">{eyebrow}</p> : null}
          {steps && steps.length > 0 ? (
            <ol className="mt-2.5">
              {steps.map((step, index) => (
                <li
                  key={step.title}
                  className="grid grid-cols-[24px_minmax(0,1fr)] gap-2.5 border-b border-line py-3"
                >
                  <span className="num pt-0.5 text-[9px] text-cobalt">
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  <span className="min-w-0">
                    <strong className="block text-[12px] font-semibold tracking-[-0.01em] text-ink">
                      {step.title}
                    </strong>
                    <span className="mt-0.5 block text-[10.5px] leading-[1.5] text-ink-muted">
                      {step.detail}
                    </span>
                  </span>
                </li>
              ))}
            </ol>
          ) : null}
          {note ? (
            <p className="mt-auto pt-5 font-mono text-[9px] leading-[1.7] tracking-[0.08em] text-ink-muted uppercase">
              {note}
            </p>
          ) : null}
        </aside>
      </div>
    </section>
  );
}
