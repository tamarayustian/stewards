export function claimMeta(input: { adderName: string | null; sharedExpenseCount: number }): string {
  const source = input.adderName ? `Added by ${input.adderName}` : 'Contact record';
  const expense = input.sharedExpenseCount === 1 ? 'expense' : 'expenses';
  return `${source} · ${input.sharedExpenseCount} ${expense}`;
}

export function claimInitial(name: string): string {
  const first = Array.from(name.trim())[0];
  return first ? first.toUpperCase() : '?';
}
