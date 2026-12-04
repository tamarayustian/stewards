'use client';

import { useState } from 'react';
import { Link2, Mail, MessageCircle } from 'lucide-react';

import { CountrySelect } from '@/components/country-select';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/toast';
import { useInviteLink } from '@/components/use-invite-link';
import { validateEmail, validatePhone } from '@/lib/auth-validation';
import { DEFAULT_COUNTRY_CODE } from '@/lib/countries';

export function InviteFriend({ bare = false }: { bare?: boolean } = {}) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [countryCode, setCountryCode] = useState<string>(DEFAULT_COUNTRY_CODE);
  const [phone, setPhone] = useState('');
  const { toast } = useToast();
  const { copyInviteLink, inviteByEmail, inviteByWhatsApp } = useInviteLink();

  const emailReady = validateEmail(email.trim()) === undefined;
  const phoneResult = validatePhone(countryCode, phone);
  const phoneReady = 'fullPhone' in phoneResult;

  async function copy() {
    const ok = await copyInviteLink({ name, email });
    if (ok) {
      toast({ title: 'Invite link copied', variant: 'success' });
    } else {
      toast({ title: 'Could not copy link', variant: 'error' });
    }
  }

  return (
    <div>
      {!bare && (
        <>
          <p className="eyebrow">Invite</p>
          <h2 className="mt-1.5 font-heading text-[19px] font-bold tracking-[-0.03em]">
            Bring someone in.
          </h2>
          <p className="mt-2 text-[11.5px] leading-relaxed text-ink-muted">
            They need an account to join. To split with someone who won&apos;t sign up, add them as
            a person instead — no account needed.
          </p>
        </>
      )}
      <div className={bare ? 'space-y-2' : 'mt-4 space-y-2'}>
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Friend's name"
          aria-label="Friend's name"
        />
        <Input
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          type="email"
          placeholder="friend@example.com"
          aria-label="Friend's email"
        />
        <div className="flex gap-2">
          <CountrySelect
            value={countryCode}
            onChange={(e) => setCountryCode(e.target.value)}
            aria-label="Country calling code"
            className="h-10 w-[106px] shrink-0"
          />
          <Input
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            type="tel"
            inputMode="numeric"
            placeholder="9123 4567"
            aria-label="Friend's WhatsApp number"
            className="flex-1"
          />
        </div>
        <Button type="button" variant="outline" className="w-full" onClick={copy}>
          <Link2 aria-hidden="true" />
          Copy invite link
        </Button>
        <div className="grid grid-cols-2 gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={!emailReady}
            title={emailReady ? undefined : 'Enter a valid email first'}
            onClick={() => inviteByEmail({ name, email })}
          >
            <Mail aria-hidden="true" />
            Email
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={!phoneReady}
            title={phoneReady ? undefined : 'Enter a valid phone number first'}
            onClick={() =>
              inviteByWhatsApp({
                name,
                email,
                phone: 'fullPhone' in phoneResult ? phoneResult.fullPhone : '',
              })
            }
          >
            <MessageCircle aria-hidden="true" />
            WhatsApp
          </Button>
        </div>
      </div>
    </div>
  );
}
