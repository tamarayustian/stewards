'use client';

import { useState } from 'react';
import { buildInviteMailto, buildInviteUrl, buildWhatsAppInvite, copyText } from '@/lib/friends';

export function useInviteLink() {
  const [copied, setCopied] = useState(false);

  function inviteUrl(input: { name: string; email: string }): string {
    return buildInviteUrl(input.name, input.email, window.location.href).toString();
  }

  async function copyInviteLink(input: { name: string; email: string }): Promise<boolean> {
    const ok = await copyText(inviteUrl(input));
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
    return ok;
  }

  function inviteByEmail(input: { name: string; email: string }) {
    window.location.href = buildInviteMailto(input.email, inviteUrl(input));
  }

  function inviteByWhatsApp(input: { name: string; email: string; phone: string }) {
    window.open(
      buildWhatsAppInvite(input.phone, inviteUrl(input)),
      '_blank',
      'noopener,noreferrer',
    );
  }

  return { copied, copyInviteLink, inviteByEmail, inviteByWhatsApp };
}
