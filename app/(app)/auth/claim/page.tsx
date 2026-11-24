import Link from 'next/link';
import { redirect } from 'next/navigation';

import { claimGhost, declineGhost } from '@/app/(app)/actions';
import { PageHead } from '@/components/page-head';
import { Button } from '@/components/ui/button';
import { getCurrentUser } from '@/lib/auth';
import { claimInitial, claimMeta } from '@/lib/claim-view';
import { listPendingClaims } from '@/lib/claims';

async function onSubmitClaim(formData: FormData) {
  'use server';
  await claimGhost({}, formData);
}

async function onSubmitDecline(formData: FormData) {
  'use server';
  await declineGhost({}, formData);
}

export default async function ClaimPage() {
  const user = await getCurrentUser();
  if (!user) redirect('/login');

  const claims = await listPendingClaims(user.id);

  return (
    <div className="space-y-6">
      <PageHead
        eyebrow="Identity · claim"
        title="Is this you?"
        sub={
          claims.length > 0
            ? 'Someone added you before you joined Stewards.'
            : 'Claims appear here when someone adds you before you have an account.'
        }
        className="border-b-0 pb-0"
      />

      {claims.length > 0 ? (
        <>
          <ul className="mt-6 max-w-[760px] list-none border-t-2 border-ink p-0">
            {claims.map((claim) => (
              <li
                key={claim.claimId}
                className="grid grid-cols-[56px_minmax(0,1fr)] items-center gap-4 border-b border-line py-5 sm:grid-cols-[56px_minmax(0,1fr)_auto]"
              >
                <span
                  className="grid size-14 place-items-center rounded-full border border-dashed border-line-strong bg-soft font-heading text-[17px] font-bold text-ink-muted"
                  aria-hidden
                >
                  {claimInitial(claim.ghostName)}
                </span>
                <div className="min-w-0">
                  <p className="font-heading text-[19px] leading-tight font-bold tracking-[-0.02em] break-words text-ink">
                    {claim.ghostName}
                  </p>
                  <p className="mt-1 text-[11px] leading-snug break-words text-ink-muted">
                    {claimMeta(claim)}
                  </p>
                </div>
                <div className="col-span-2 flex w-full gap-2 sm:col-span-1 sm:w-auto">
                  <form action={onSubmitClaim} className="flex-1 sm:flex-none">
                    <input type="hidden" name="claimId" value={claim.claimId} />
                    <Button type="submit" className="h-11 w-full sm:h-[38px] sm:w-auto">
                      That’s me
                    </Button>
                  </form>
                  <form action={onSubmitDecline} className="flex-1 sm:flex-none">
                    <input type="hidden" name="claimId" value={claim.claimId} />
                    <Button
                      type="submit"
                      variant="outline"
                      className="h-11 w-full sm:h-[38px] sm:w-auto"
                    >
                      Not me
                    </Button>
                  </form>
                </div>
              </li>
            ))}
          </ul>
          <p className="mt-2.5 text-[10px] leading-relaxed text-ink-muted">
            Claims keep old expenses attached to the right person.
          </p>
        </>
      ) : (
        <div className="mt-6 max-w-[760px] border-t-2 border-ink pt-6">
          <p className="inline-flex items-center gap-1.5 font-mono text-[9px] font-medium tracking-[0.16em] text-sage uppercase">
            <span className="size-[5px] bg-sage" aria-hidden />
            All clear
          </p>
          <span
            className="mt-5 grid size-16 place-items-center rounded-full border border-dashed border-line-strong bg-soft font-heading text-[17px] font-bold text-ink-muted"
            aria-hidden
          >
            —
          </span>
          <h2 className="mt-5 font-heading text-[25px] leading-none font-extrabold tracking-[-0.03em] text-ink">
            No claims waiting.
          </h2>
          <p className="mt-2 text-[12.5px] leading-relaxed text-body">Your account is ready.</p>
          <Button
            nativeButton={false}
            variant="outline"
            render={<Link href="/dashboard" />}
            className="mt-6 h-11 w-full sm:w-auto"
          >
            Back to dashboard
          </Button>
        </div>
      )}
    </div>
  );
}
