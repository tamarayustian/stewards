import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { SharePlanSnapshot } from '@/components/share-plan-snapshot';
import { SiteFooter } from '@/components/site-footer';
import { loadPublicGroupPlanShare } from '@/lib/group-plan-share-queries';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Shared plan',
  robots: { index: false, follow: false },
};

export default async function SharedPlanPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const snapshot = await loadPublicGroupPlanShare(token);
  if (!snapshot) notFound();

  return (
    <div className="flex flex-1 flex-col bg-paper text-ink">
      <header className="border-b border-line bg-paper">
        <div className="mx-auto flex h-14 max-w-[1040px] items-center justify-between gap-4 px-5 sm:h-[72px] sm:px-10">
          <div className="flex shrink-0 items-center gap-2.5">
            <span className="flex size-[29px] items-center justify-center rounded-[5px] bg-cobalt font-heading text-[15px] font-extrabold text-paper">
              §
            </span>
            <span className="font-heading text-[21px] font-extrabold tracking-[-0.03em] text-ink">
              Stewards
            </span>
          </div>
          <span className="font-mono text-[8px] uppercase tracking-[0.14em] text-ink-muted">
            Shared snapshot · read-only
          </span>
        </div>
      </header>
      <main className="mx-auto w-full max-w-[1040px] flex-1 px-5 py-8 sm:px-10 sm:py-12">
        <SharePlanSnapshot snapshot={snapshot} />
      </main>
      <SiteFooter />
    </div>
  );
}
