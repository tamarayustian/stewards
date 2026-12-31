import { type Currency } from '@/lib/currencies';

/**
 * Server-side exchange rate lookup. Same Frankfurter endpoint, timeout and
 * validation contract as the `/api/rates` proxy, for callers that already run
 * on the server and cannot rely on a relative browser fetch.
 */
export async function fetchExchangeRateServer(
  from: Currency,
  to: Currency,
): Promise<{ rate: number } | { error: string }> {
  if (from === to) {
    return { rate: 1 };
  }

  try {
    const res = await fetch(`https://api.frankfurter.app/latest?from=${from}&to=${to}`, {
      signal: AbortSignal.timeout(5000),
    });

    if (!res.ok) {
      return { error: `Exchange rate API returned ${res.status}.` };
    }

    const data = await res.json();
    const rate = data.rates?.[to.toUpperCase()];

    if (rate === undefined || rate === null) {
      return { error: `Rate not available for ${from} → ${to}.` };
    }

    if (typeof rate !== 'number' || rate <= 0) {
      return { error: `Invalid rate value: ${rate}` };
    }

    return { rate };
  } catch (err) {
    if (err instanceof Error && err.name === 'TimeoutError') {
      return { error: 'Exchange rate request timed out.' };
    }
    return { error: 'Failed to fetch exchange rate.' };
  }
}
