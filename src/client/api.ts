import { t } from '../i18n/index.ts';

export type Answer<T> = { ok: true; data: T } | { ok: false; status: number; message: string };

async function call<T>(path: string, options?: RequestInit): Promise<Answer<T>> {
  let response: Response;
  try {
    response = await fetch(path, options);
  } catch {
    return { ok: false, status: 0, message: t('error.network') };
  }
  const data = await response.json().catch(() => null);
  if (response.ok) return { ok: true, data: data as T };
  const message = (data as { error?: { message?: string } } | null)?.error?.message;
  return { ok: false, status: response.status, message: message ?? t('error.text') };
}

export const get = <T>(path: string) => call<T>(path);

export const post = <T>(path: string, body: unknown = {}) =>
  call<T>(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
