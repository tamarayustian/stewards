'use client';

import { Lock } from 'lucide-react';
import Link from 'next/link';
import { startTransition, useActionState, useState } from 'react';

import { login } from '@/app/auth/actions';
import { validateEmail, validatePassword } from '@/lib/auth-validation';
import { AuthSheet } from '@/components/auth-sheet';
import { FormError } from '@/components/form-message';
import { PasswordInput } from '@/components/password-input';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

type LoginErrors = { email?: string; password?: string };

function LoginPage() {
  const [state, action, pending] = useActionState(login, undefined);
  const [errors, setErrors] = useState<LoginErrors>({});

  function validate(formData: FormData): boolean {
    const next: LoginErrors = {};
    const email = String(formData.get('email') ?? '');
    const password = String(formData.get('password') ?? '');
    const emailError = validateEmail(email);
    const passwordError = validatePassword(password);
    if (emailError) next.email = emailError;
    if (passwordError) next.password = passwordError;
    setErrors(next);
    return Object.keys(next).length === 0;
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    if (validate(formData)) {
      startTransition(() => action(formData));
    }
  }

  return (
    <AuthSheet
      eyebrow="Welcome back"
      title={
        <>
          Pick up
          <br />
          the tab.
        </>
      }
      sub="Your people, your balances, and every open tab — right where you left them."
      sheetNo="Form / 01"
    >
      <form onSubmit={handleSubmit} noValidate className="grid gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor="email">Email</Label>
          <Input
            id="email"
            name="email"
            type="email"
            required
            autoComplete="email"
            placeholder="you@stewards.app"
            className="h-11"
            aria-invalid={errors.email ? true : undefined}
            aria-describedby={errors.email ? 'email-error' : undefined}
          />
          <FormError id="email-error" message={errors.email} />
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="password">Password</Label>
          <PasswordInput
            id="password"
            name="password"
            required
            minLength={6}
            autoComplete="current-password"
            className="h-11"
            aria-invalid={errors.password ? true : undefined}
            aria-describedby={errors.password ? 'password-error' : undefined}
          />
          <FormError id="password-error" message={errors.password} />
        </div>

        <FormError message={state?.error} className="text-[12px]" />

        <Button type="submit" disabled={pending} className="h-12 w-full text-[13px]">
          {pending ? 'Signing in…' : 'Sign in'}
        </Button>
      </form>

      <p className="mt-3.5 text-center text-[12px] leading-[1.5] text-ink-muted">
        New here?{' '}
        <Link
          href="/register"
          className="font-medium text-cobalt underline underline-offset-4 hover:text-cobalt-deep"
        >
          Open a tab
        </Link>
      </p>

      <p className="mt-4 flex items-start gap-[7px] border-t border-line pt-[13px] text-[10.5px] leading-[1.5] text-ink-muted">
        <Lock aria-hidden className="mt-px size-3 shrink-0" />
        Email confirmation keeps the ledger yours.
      </p>
    </AuthSheet>
  );
}

export default LoginPage;
