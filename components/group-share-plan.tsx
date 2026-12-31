'use client';

import { useActionState, useState } from 'react';

import { shareGroupPlan } from '@/app/(app)/actions';
import { FormError } from '@/components/form-message';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { copyText } from '@/lib/friends';
import {
  buildGroupPlanShareMessage,
  formatShareDateTime,
  type GroupPlanShareSnapshot,
  type GroupPlanView,
} from '@/lib/group-plan-share';

type ShareGroupPlanResult =
  | { ok: true; token: string; snapshot: GroupPlanShareSnapshot }
  | { error: string };

export function GroupSharePlan({
  groupId,
  planView,
}: {
  groupId: string;
  planView: GroupPlanView;
}) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [share, setShare] = useState<{ token: string; snapshot: GroupPlanShareSnapshot } | null>(
    null,
  );
  const [state, action, pending] = useActionState<ShareGroupPlanResult | undefined, FormData>(
    async (_prev, formData) => {
      try {
        const result = await shareGroupPlan(undefined, formData);
        if ('token' in result && result.token && result.snapshot) {
          setShare({ token: result.token, snapshot: result.snapshot });
          setOpen(true);
        }
        return result;
      } catch {
        return { error: 'Could not create share link. Try again.' };
      }
    },
    undefined,
  );

  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  const url = share ? `${origin}/share/${share.token}` : '';
  const message = share ? buildGroupPlanShareMessage(share.snapshot, url) : '';

  async function copy(value: string, successTitle: string) {
    const ok = await copyText(value);
    toast({
      title: ok ? successTitle : 'Could not copy',
      variant: ok ? 'success' : 'error',
    });
  }

  return (
    <>
      <form action={action} className="flex flex-col items-end gap-1">
        <input type="hidden" name="groupId" value={groupId} />
        <input type="hidden" name="planView" value={planView} />
        <Button type="submit" size="sm" variant="outline" disabled={pending}>
          {pending ? 'Sharing…' : 'Share plan'}
        </Button>
        <FormError message={state && 'error' in state ? state.error : undefined} />
      </form>
      <Dialog
        open={open}
        onOpenChange={(nextOpen) => {
          setOpen(nextOpen);
          if (!nextOpen) setShare(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Share plan</DialogTitle>
            <DialogDescription>
              Anyone with this link can view a read-only snapshot of the{' '}
              {planView === 'native' ? 'native' : 'converted'} view. No account needed.
            </DialogDescription>
          </DialogHeader>
          {share ? (
            <>
              <pre className="max-h-[240px] overflow-y-auto rounded-md border border-line bg-soft/40 p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words text-ink">
                {message}
              </pre>
              <p className="mt-2 text-[11px] text-ink-muted">
                {planView === 'native' ? 'Native view' : 'Converted view'} · Link expires in 3 days
                — {formatShareDateTime(share.snapshot.expiresAt)}
              </p>
              <DialogFooter>
                <Button
                  size="sm"
                  nativeButton={false}
                  render={
                    <a
                      href={`https://wa.me/?text=${encodeURIComponent(message)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                    />
                  }
                >
                  Open WhatsApp
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => copy(message, 'Message copied')}
                >
                  Copy message
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => copy(url, 'Link copied')}
                >
                  Copy link
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
