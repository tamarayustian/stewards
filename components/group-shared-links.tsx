'use client';

import { revokeGroupPlanShare } from '@/app/(app)/actions';
import { ConfirmAction } from '@/components/confirm-action';
import { SectionLine } from '@/components/section-line';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import { copyText } from '@/lib/friends';
import { buildGroupPlanShareMessage, formatShareDateTime } from '@/lib/group-plan-share';
import type { ActiveGroupPlanShare } from '@/lib/group-plan-share-queries';

async function revokeShare(_prev: unknown, formData: FormData) {
  const result = await revokeGroupPlanShare(_prev, formData);
  return 'error' in result ? result : {};
}

export function GroupSharedLinks({
  groupId,
  links,
}: {
  groupId: string;
  links: readonly ActiveGroupPlanShare[];
}) {
  const { toast } = useToast();
  if (links.length === 0) return null;

  function linkUrl(link: ActiveGroupPlanShare): string {
    return `${window.location.origin}/share/${link.token}`;
  }

  async function copyLink(link: ActiveGroupPlanShare) {
    const ok = await copyText(linkUrl(link));
    toast({
      title: ok ? 'Link copied' : 'Could not copy',
      variant: ok ? 'success' : 'error',
    });
  }

  function openWhatsApp(link: ActiveGroupPlanShare) {
    const message = buildGroupPlanShareMessage(link.snapshot, linkUrl(link));
    window.open(
      `https://wa.me/?text=${encodeURIComponent(message)}`,
      '_blank',
      'noopener,noreferrer',
    );
  }

  return (
    <SectionLine title="Shared links" meta={`${links.length} active`}>
      <ul className="border-t border-line">
        {links.map((link) => (
          <li key={link.id} className="border-b border-line py-2.5">
            <div className="min-w-0">
              <p className="text-[12px] text-ink">Created {formatShareDateTime(link.createdAt)}</p>
              <p className="text-[10.5px] text-ink-muted">
                Expires {formatShareDateTime(link.expiresAt)}
              </p>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <Button type="button" variant="outline" size="xs" onClick={() => copyLink(link)}>
                Copy link
              </Button>
              <Button type="button" variant="outline" size="xs" onClick={() => openWhatsApp(link)}>
                Open WhatsApp
              </Button>
              <ConfirmAction
                action={revokeShare}
                fields={[
                  { name: 'shareId', value: link.id },
                  { name: 'groupId', value: groupId },
                ]}
                title="Stop sharing this plan?"
                description="Anyone with this link will see it as no longer available."
                confirmLabel="Stop sharing"
                pendingLabel="Stopping…"
                successMessage="Sharing stopped"
                cancelLabel="Keep link"
                trigger={
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="text-rust hover:bg-rust/10"
                  >
                    Stop sharing
                  </Button>
                }
              />
            </div>
          </li>
        ))}
      </ul>
    </SectionLine>
  );
}
