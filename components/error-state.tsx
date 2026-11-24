import { cn } from '@/lib/utils';

export function ErrorState({
  eyebrow,
  ghost,
  title,
  message,
  note,
  children,
}: {
  eyebrow: string;
  ghost?: string;
  title: string;
  message: string;
  note?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="relative mx-auto w-full max-w-[1040px]">
      <div
        className={cn(
          'grid gap-6 border-y border-line border-t-2 border-t-ink py-8 lg:py-10',
          ghost && 'lg:grid-cols-[minmax(0,430px)_minmax(0,1fr)] lg:items-center lg:gap-12',
        )}
      >
        {ghost ? (
          <span
            aria-hidden="true"
            className="font-heading text-[clamp(96px,18vw,140px)] leading-[0.8] font-extrabold tracking-[-0.08em] text-transparent [-webkit-text-stroke:1.4px_var(--line-strong)] select-none"
          >
            {ghost}
          </span>
        ) : null}
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span aria-hidden="true" className="size-[5px] shrink-0 bg-cobalt" />
            <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-muted">
              {eyebrow}
            </p>
          </div>
          <h1 className="mt-3 max-w-[15ch] font-heading text-[clamp(32px,3.5vw,50px)] leading-[0.98] font-extrabold tracking-[-0.05em] text-ink">
            {title}
          </h1>
          <p className="mt-3 max-w-[46ch] text-[14px] leading-[1.6] text-body">{message}</p>
          <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center [&>*]:h-11 [&>*]:w-full sm:[&>*]:w-auto">
            {children}
          </div>
          {note ? (
            <p className="mt-5 font-mono text-[8px] uppercase tracking-[0.05em] text-ink-muted [&_a]:normal-case [&_a]:text-cobalt [&_a]:underline [&_a]:underline-offset-2">
              {note}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
