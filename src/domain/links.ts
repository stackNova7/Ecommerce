/** Only paths inside the store are allowed after login, so a link cannot send people elsewhere. */
export function safeNext(next: string | null | undefined, fallback = '/account'): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || /[\\\u0000-\u001f]/.test(next))
    return fallback;
  return next;
}
