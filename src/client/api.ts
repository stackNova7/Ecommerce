import { t } from '../i18n/index.ts';

export type Answer<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      status: number;
      message: string;
      /** For a form: what is wrong with each field, by name. */
      fields?: Record<string, string>;
    };

async function call<T>(path: string, options?: RequestInit): Promise<Answer<T>> {
  let response: Response;
  try {
    response = await fetch(path, options);
  } catch {
    return { ok: false, status: 0, message: t('error.network') };
  }
  const data = await response.json().catch(() => null);
  if (response.ok) return { ok: true, data: data as T };
  type Failure = { error?: { message?: string; fields?: Record<string, string> } };
  const error = (data as Failure | null)?.error;
  return {
    ok: false,
    status: response.status,
    message: error?.message ?? t('error.text'),
    ...(error?.fields ? { fields: error.fields } : {}),
  };
}

export const get = <T>(path: string) => call<T>(path);

const send =
  (method: 'POST' | 'PUT' | 'DELETE') =>
  <T>(path: string, body: unknown = {}) =>
    call<T>(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
export const post = send('POST');
export const put = send('PUT');
export const remove = send('DELETE');
