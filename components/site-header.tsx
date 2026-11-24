'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

const sectionLinks = [
  { href: '/#ledger-section', label: 'The ledger' },
  { href: '/#how', label: 'How it works' },
  { href: '/#settle', label: 'Settle' },
];

export function SiteHeader({ signedIn }: { signedIn: boolean }) {
  const pathname = usePathname();
  const isHome = pathname === '/';

  const actions = signedIn ? (
    <>
      {isHome && (
        <Link
          href="/login"
          className="hidden font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-cobalt hover:underline sm:inline"
        >
          See a live tab
        </Link>
      )}
      <Button
        nativeButton={false}
        render={<Link href="/dashboard" />}
        className={cn(!isHome && 'h-11')}
      >
        Open app
      </Button>
    </>
  ) : isHome ? (
    <>
      <Button
        variant="ghost"
        nativeButton={false}
        render={<Link href="/login" />}
        className="hidden sm:inline-flex"
      >
        Sign in
      </Button>
      <Button nativeButton={false} render={<Link href="/register" />}>
        Start a tab
      </Button>
    </>
  ) : (
    <Button
      nativeButton={false}
      render={<Link href={pathname === '/register' ? '/login' : '/register'} />}
      className="h-11"
    >
      {pathname === '/register' ? 'Sign in' : 'Start a tab'}
    </Button>
  );

  return (
    <header className="border-b border-line bg-paper">
      <div
        className={cn(
          'mx-auto flex max-w-[1320px] items-center justify-between gap-6 px-5 sm:px-10',
          isHome ? 'py-5' : 'h-14 sm:h-[72px]',
        )}
      >
        <Link href="/" className="flex shrink-0 items-center gap-2.5">
          <span
            className={cn(
              'flex items-center justify-center rounded-[5px] bg-cobalt font-heading text-[15px] font-extrabold text-paper',
              isHome ? 'size-7' : 'size-[29px]',
            )}
          >
            §
          </span>
          <span
            className={cn(
              'font-heading font-extrabold tracking-[-0.03em] text-ink',
              isHome ? 'text-[17px]' : 'text-[21px]',
            )}
          >
            Stewards
          </span>
        </Link>

        {isHome && (
          <nav className="hidden items-center gap-6 md:flex" aria-label="Landing sections">
            {sectionLinks.map((link) => (
              <a
                key={link.href}
                href={link.href}
                className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-ink-muted transition-colors hover:text-ink"
              >
                {link.label}
              </a>
            ))}
          </nav>
        )}

        <div className="flex shrink-0 items-center gap-3">{actions}</div>
      </div>
    </header>
  );
}
