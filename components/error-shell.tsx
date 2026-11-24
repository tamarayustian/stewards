import Link from 'next/link';

import { SiteFooter } from '@/components/site-footer';

export function ErrorShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-1 flex-col bg-paper text-ink">
      <header className="border-b border-line bg-paper">
        <div className="mx-auto flex h-14 max-w-[1320px] items-center justify-between gap-6 px-5 sm:h-[72px] sm:px-10">
          <Link href="/" className="flex shrink-0 items-center gap-2.5">
            <span className="flex size-[29px] items-center justify-center rounded-[5px] bg-cobalt font-heading text-[15px] font-extrabold text-paper">
              §
            </span>
            <span className="font-heading text-[21px] font-extrabold tracking-[-0.03em] text-ink">
              Stewards
            </span>
          </Link>
          <a
            href="mailto:support@stewards.app"
            className="font-mono text-[8px] uppercase tracking-[0.14em] text-ink-muted transition-colors hover:text-ink"
          >
            Contact
          </a>
        </div>
      </header>
      <main className="relative flex flex-1 items-center px-5 py-10 sm:px-10 sm:py-12">
        {children}
      </main>
      <SiteFooter />
    </div>
  );
}
