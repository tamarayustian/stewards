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
// pushed onto borrowers. Each leftover cent goes one at a time to the payer
// first, then the other participants in order, so no share differs by more
// than one cent.
export function equalParticipantAmounts(
  participants: SplitParticipant[],
  amount: string,
  payerId?: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (participants.length === 0) return out;

  const total = totalCents(amount);
  const base = Math.floor(total / participants.length);
  const remainder = total - base * participants.length;
  const payer = payerId ? participants.find((p) => p.id === payerId) : undefined;
  const ordered = payer ? [payer, ...participants.filter((p) => p.id !== payer.id)] : participants;

  ordered.forEach((p, index) => {
    out[p.id] = formatAmount(base + (index < remainder ? 1 : 0));
  });
  return out;
}
