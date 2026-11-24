'use client';

// The last-resort boundary replaces the root layout and renders outside the
// router, so its chrome uses plain anchors rather than next/link.
/* eslint-disable @next/next/no-html-link-for-pages */

import { ErrorState } from '@/components/error-state';
import { Button } from '@/components/ui/button';
import { dmSans, jetBrainsMono, syne } from '@/lib/fonts';
import './globals.css';

export default function GlobalError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html
      lang="en"
      className={`${syne.variable} ${dmSans.variable} ${jetBrainsMono.variable} h-dvh antialiased`}
    >
      <body className="flex min-h-dvh flex-col bg-paper text-ink">
        <header className="border-b border-line bg-paper">
          <div className="mx-auto flex h-14 max-w-[1320px] items-center justify-between gap-6 px-5 sm:h-[72px] sm:px-10">
            <a href="/" className="flex shrink-0 items-center gap-2.5">
              <span className="flex size-[29px] items-center justify-center rounded-[5px] bg-cobalt font-heading text-[15px] font-extrabold text-paper">
                §
              </span>
              <span className="font-heading text-[21px] font-extrabold tracking-[-0.03em] text-ink">
                Stewards
              </span>
            </a>
            <a
              href="mailto:support@stewards.app"
              className="font-mono text-[8px] uppercase tracking-[0.14em] text-ink-muted transition-colors hover:text-ink"
            >
              Contact
            </a>
          </div>
        </header>
        <main className="relative flex flex-1 items-center px-5 py-10 sm:px-10 sm:py-12">
          <ErrorState
            eyebrow="Runtime error"
            ghost="500"
            title="Something broke on our end."
            message="Nothing you did, and nothing is lost. Try again and we’ll pick the ledger back up where it stopped."
            note={
              <>
                Still stuck? <a href="mailto:support@stewards.app">support@stewards.app</a>
              </>
            }
          >
            <Button variant="outline" nativeButton={false} render={<a href="/" />}>
              Back home
            </Button>
            <Button onClick={() => reset()}>Try again</Button>
          </ErrorState>
        </main>
        <footer className="border-t border-line bg-paper">
          <div className="mx-auto flex max-w-[1320px] flex-wrap items-center justify-between gap-3 px-5 py-6 font-mono text-[8.5px] uppercase tracking-[0.16em] text-ink-muted sm:px-10">
            <span>Stewards — split expenses, faithfully.</span>
            <nav className="flex flex-wrap items-center gap-4" aria-label="Legal">
              <a href="/privacy" className="hover:text-ink">
                Privacy
              </a>
              <a href="/terms" className="hover:text-ink">
                Terms
              </a>
              <a href="mailto:support@stewards.app" className="hover:text-ink">
                Contact
              </a>
            </nav>
          </div>
        </footer>
      </body>
    </html>
  );
}
