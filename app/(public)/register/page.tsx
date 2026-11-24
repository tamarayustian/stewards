'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { startTransition, Suspense, useActionState, useState } from 'react';

import { signup } from '@/app/auth/actions';
import { validateEmail, validatePassword, validatePhone } from '@/lib/auth-validation';
import { AuthSheet } from '@/components/auth-sheet';
import { CountrySelect } from '@/components/country-select';
import { CurrencySelect } from '@/components/currency-select';
import { FormError } from '@/components/form-message';
import { PasswordInput } from '@/components/password-input';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { DEFAULT_COUNTRY_CODE } from '@/lib/countries';
import { CURRENCIES } from '@/lib/currencies';

function RegisterForm() {
  const searchParams = useSearchParams();
  const [state, action, pending] = useActionState(signup, undefined);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const prefilledName = searchParams?.get('name') ?? '';
  const prefilledEmail = searchParams?.get('email') ?? '';
  const invited = Boolean(prefilledName || prefilledEmail);

  function validate(formData: FormData) {
    const name = formData.get('name') as string;
    const email = formData.get('email') as string;
    const password = formData.get('password') as string;
    const confirmPassword = formData.get('confirmPassword') as string;
    const countryCode = formData.get('countryCode') as string;
    const phone = formData.get('phone') as string;
    const newErrors: Record<string, string> = {};

    if (!name || name.trim().length === 0) {
      newErrors.name = 'Name is required.';
    }

    const emailError = validateEmail(email);
    const passwordError = validatePassword(password);
    if (emailError) newErrors.email = emailError;
    if (passwordError) newErrors.password = passwordError;

    const phoneResult = validatePhone(countryCode, phone);
    if ('error' in phoneResult) {
      newErrors.phone = phoneResult.error;
    }

    const currency = formData.get('currency') as string;
    if (!currency || !(currency in CURRENCIES)) {
      newErrors.currency = 'Please select a currency.';
    }

    if (password !== confirmPassword) {
      newErrors.confirmPassword = 'Passwords do not match.';
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    if (validate(formData)) {
      startTransition(() => {
        action(formData);
      });
    }
  }

  if (state?.success) {
    return (
      <AuthSheet
        eyebrow="One more step"
        title="Check your email."
        sub={
          <>
            We sent a confirmation link to{' '}
            <span className="break-words text-ink">{state.success}</span>.
          </>
        }
      >
        <p className="text-[13px] leading-[1.6] text-body">
          Click the link to activate your account, then sign in.
        </p>
        <p className="mt-3 text-[11px] leading-[1.6] text-ink-muted">
          Didn&apos;t receive it? Check your spam folder or try signing up again.
        </p>
        <Button
          variant="outline"
          className="mt-5 h-11 w-full text-[13px]"
          nativeButton={false}
          render={<Link href="/login" />}
        >
          Go to sign in
        </Button>
      </AuthSheet>
    );
  }

  return (
    <AuthSheet
      eyebrow="Open a tab"
      title={
        <>
          Start keeping
          <br />
          the tab.
        </>
      }
      sub="One account for every dinner, flat and trip."
      sheetNo="Form / 02"
      variant="register"
    >
      {invited && (
        <p className="mb-4 border border-cobalt/25 bg-tint px-3 py-2 text-[11.5px] leading-snug text-ink">
          You were invited to Stewards. Confirm your details to join.
        </p>
      )}

      <form onSubmit={handleSubmit} noValidate className="grid gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor="name">Name</Label>
          <Input
            id="name"
            name="name"
            required
            autoComplete="name"
            defaultValue={prefilledName}
            className="h-11"
            aria-invalid={errors.name ? true : undefined}
            aria-describedby={errors.name ? 'name-error' : undefined}
          />
          <FormError id="name-error" message={errors.name} />
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="email">Email</Label>
          <Input
            id="email"
            name="email"
            type="email"
            required
            autoComplete="email"
            defaultValue={prefilledEmail}
            className="h-11"
            aria-invalid={errors.email ? true : undefined}
            aria-describedby={errors.email ? 'email-error' : undefined}
          />
          <FormError id="email-error" message={errors.email} />
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="phone">Phone number</Label>
          <div className="flex gap-2">
            <CountrySelect
              id="countryCode"
              name="countryCode"
              defaultValue={DEFAULT_COUNTRY_CODE}
              aria-label="Country calling code"
              className="h-11 w-[106px] shrink-0"
            />
            <Input
              id="phone"
              name="phone"
              type="tel"
              inputMode="numeric"
              placeholder="9123 4567"
              autoComplete="tel-national"
              required
              className="h-11 flex-1"
              aria-invalid={errors.phone ? true : undefined}
              aria-describedby={errors.phone ? 'phone-error' : undefined}
            />
          </div>
          <FormError id="phone-error" message={errors.phone} />
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="currency">Currency</Label>
          <CurrencySelect
            id="currency"
            name="currency"
            defaultValue="HKD"
            className="h-11"
            aria-invalid={errors.currency ? true : undefined}
            aria-describedby={errors.currency ? 'currency-error' : undefined}
          />
          <FormError id="currency-error" message={errors.currency} />
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="password">Password</Label>
          <PasswordInput
            id="password"
            name="password"
            required
            minLength={6}
            autoComplete="new-password"
            className="h-11"
            aria-invalid={errors.password ? true : undefined}
            aria-describedby={errors.password ? 'password-error' : undefined}
          />
          <p className="text-[11px] text-ink-muted">At least 6 characters.</p>
          <FormError id="password-error" message={errors.password} />
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="confirmPassword">Confirm password</Label>
          <PasswordInput
            id="confirmPassword"
            name="confirmPassword"
            required
            minLength={6}
            autoComplete="new-password"
            className="h-11"
            aria-invalid={errors.confirmPassword ? true : undefined}
            aria-describedby={errors.confirmPassword ? 'confirmPassword-error' : undefined}
          />
          <FormError id="confirmPassword-error" message={errors.confirmPassword} />
        </div>

        {state?.exists ? (
          <p role="alert" className="text-[12px] text-rust">
            This email already has a tab.{' '}
            <Link
              href="/login"
              className="font-medium text-cobalt underline underline-offset-4 hover:text-cobalt-deep"
            >
              Sign in instead.
            </Link>
          </p>
        ) : (
          <FormError message={state?.error} className="text-[12px]" />
        )}

        <Button type="submit" disabled={pending} className="h-12 w-full text-[13px]">
          {pending ? 'Creating account…' : 'Create account'}
        </Button>
      </form>

      <p className="mt-3.5 text-center text-[12px] leading-[1.5] text-ink-muted">
        Already on the tab?{' '}
        <Link
          href="/login"
          className="font-medium text-cobalt underline underline-offset-4 hover:text-cobalt-deep"
        >
          Sign in
        </Link>
      </p>

      <p className="mt-4 border-t border-line pt-[13px] text-center text-[9.5px] leading-[1.5] text-ink-muted">
        By opening a tab you agree to the{' '}
        <Link
          href="/terms"
          className="text-cobalt underline underline-offset-4 hover:text-cobalt-deep"
        >
          Terms
        </Link>{' '}
        and{' '}
        <Link
          href="/privacy"
          className="text-cobalt underline underline-offset-4 hover:text-cobalt-deep"
        >
          Privacy Policy
        </Link>
        .
      </p>
    </AuthSheet>
  );
}

export default function RegisterPage() {
  return (
    <Suspense fallback={null}>
      <RegisterForm />
    </Suspense>
  );
}
