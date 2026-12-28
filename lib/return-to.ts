/** Only same-origin absolute paths are allowed as post-action destinations. */
export function safeReturnTo(
  value: string | null | undefined,
  fallback = '/dashboard',
): string {
  return value && /^\/(?![/\\])/.test(value) ? value : fallback;
}
