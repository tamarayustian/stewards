import { cn } from '@/lib/utils';

type AuthSheetProps = {
  eyebrow: string;
  title: React.ReactNode;
  sub?: React.ReactNode;
  sheetNo?: string;
  variant?: 'login' | 'register';
  children: React.ReactNode;
};

export function AuthSheet({
  eyebrow,
  title,
  sub,
  sheetNo,
  variant = 'login',
  children,
}: AuthSheetProps) {
  const isRegister = variant === 'register';

  return (
    <div className="flex flex-1 items-start justify-center px-6 pt-10 pb-16 sm:pt-16">
      <div
        className={cn(
          'relative w-full max-w-[440px] rounded-[8px] border border-line-strong border-t-2 border-ink bg-paper px-6 py-7 sm:px-9',
          isRegister ? 'sm:py-6' : 'sm:py-7',
        )}
      >
        {sheetNo && (
          <span className="absolute top-[23px] right-[25px] hidden font-mono text-[8px] uppercase tracking-[0.08em] text-ink-muted sm:block">
            {sheetNo}
          </span>
        )}
        <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-muted">
          {eyebrow}
        </p>
        <h1
          className={cn(
            'mt-3.5 font-heading text-[clamp(32px,3.4vw,46px)] leading-[0.94] font-extrabold tracking-[-0.05em] text-ink',
            isRegister && 'sm:text-[42px]',
          )}
        >
          {title}
        </h1>
        {sub && (
          <p
            className={cn(
              'mt-3 text-[13px] leading-[1.6] text-body',
              isRegister ? 'max-w-[39ch]' : 'max-w-[36ch]',
            )}
          >
            {sub}
          </p>
        )}
        <div className="mt-6">{children}</div>
      </div>
    </div>
  );
}
