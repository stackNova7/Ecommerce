import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { t, type TextKey } from '../i18n/index.ts';

export type ErrorCode = Extract<TextKey, `error.${string}`> extends `error.${infer Name}` ? Name : never;

/** Every API error has the same shape: a code for programs and a sentence for people. */
export function problem(
  c: Context,
  status: ContentfulStatusCode,
  code: ErrorCode,
  values: Record<string, string | number> = {},
  /** For a form: what is wrong with each field, by name. */
  fields?: Record<string, string>,
) {
  return c.json(
    { error: { code, message: t(`error.${code}` as TextKey, values), ...(fields ? { fields } : {}) } },
    status,
  );
}
