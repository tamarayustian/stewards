export interface SplitParticipant {
  id: string;
  name: string;
}

export function totalCents(value: string): number {
  const n = Math.round(parseFloat(value || '0') * 100);
  return Number.isFinite(n) ? n : 0;
}

export function formatAmount(cents: number): string {
  return (cents / 100).toFixed(2);
}

// Natural split over every participant, including whoever paid. Each row is
// that person's share of the bill, so the whole total is divided rather than
// pushed onto borrowers. Any rounding remainder lands on the last participant
// in the order given, which keeps the result payer-agnostic.
export function equalParticipantAmounts(
  participants: SplitParticipant[],
  amount: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (participants.length === 0) return out;

  const total = totalCents(amount);
  const base = Math.floor(total / participants.length);
  const remainder = total - base * participants.length;

  participants.forEach((p, index) => {
    out[p.id] = formatAmount(index === participants.length - 1 ? base + remainder : base);
  });
  return out;
}
