import { z } from 'zod';
import { t } from '../i18n/index.ts';

/** Text fields that every form shares. */
export const most = (length: number) => z.string().trim().max(length, t('input.tooLong', { length }));
export const needed = (length: number) => most(length).min(1, t('input.needed'));
export const optional = (length: number) =>
  most(length)
    .nullable()
    .default(null)
    .transform((value) => value || null);

/** { "versions.0.sku": "Use letters…" }: the first problem of each field. */
export function fieldProblems(error: z.ZodError): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of error.issues) fields[issue.path.join('.')] ??= issue.message;
  return fields;
}
