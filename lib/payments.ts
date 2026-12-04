export interface PaymentDetails {
  /** A phone number, email, or 7-digit FPS identifier. Free-form: the banks differ. */
  fpsId: string | null;
  /** A normalised `https://payme.hsbc/<handle>` link. */
  paymeLink: string | null;
}

export const NO_PAYMENT_DETAILS: PaymentDetails = { fpsId: null, paymeLink: null };

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const PAYME_RE = /^(?:https?:\/\/)?(?:www\.)?payme\.hsbc(?:\.com)?\/([A-Za-z0-9._-]+)\/?$/i;

export function normalizeFpsId(raw: string): { value: string | null } | { error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { value: null };
  if (CONTROL_CHARS.test(trimmed)) {
    return { error: 'FPS ID cannot contain line breaks.' };
  }
  if (trimmed.length > 64) {
    return { error: 'Keep the FPS ID under 64 characters.' };
  }
  return { value: trimmed };
}

export function normalizePaymeLink(raw: string): { value: string | null } | { error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { value: null };
  const match = PAYME_RE.exec(trimmed);
  if (!match) {
    return { error: 'Paste your PayMe link, like payme.hsbc/yourname.' };
  }
  return { value: `https://payme.hsbc/${match[1]}` };
}

export function parsePaymentDetails(
  fpsRaw: string,
  paymeRaw: string,
): { value: PaymentDetails } | { error: string } {
  const fps = normalizeFpsId(fpsRaw);
  if ('error' in fps) return fps;
  const payme = normalizePaymeLink(paymeRaw);
  if ('error' in payme) return payme;
  return { value: { fpsId: fps.value, paymeLink: payme.value } };
}

export function hasPaymentDetails(payment: PaymentDetails): boolean {
  return payment.fpsId !== null || payment.paymeLink !== null;
}

/** The exact lines a reminder carries, in the order they are shown. */
export function paymentLines(payment: PaymentDetails): string[] {
  const lines: string[] = [];
  if (payment.fpsId) lines.push(`FPS · ${payment.fpsId}`);
  if (payment.paymeLink) lines.push(`PayMe · ${payment.paymeLink}`);
  return lines;
}
