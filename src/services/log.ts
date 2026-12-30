/**
 * Writes an error to the log without personal data. Database errors carry the values of the failed
 * query, such as email addresses, so only the cause is written.
 */
export function logError(where: string, error: unknown) {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  if (!(cause instanceof Error)) return console.error(where, 'unknown error');
  console.error(where, cause.name, cause.message, (cause as { code?: string }).code ?? '');
}

/** True when two requests tried to create the same row at the same moment. */
export function isDuplicate(error: unknown): boolean {
  const cause = error instanceof Error ? (error.cause ?? error) : null;
  return (cause as { code?: string } | null)?.code === '23505';
}
