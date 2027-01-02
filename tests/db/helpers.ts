import { Hono } from 'hono';
import { Client } from 'pg';
import { vi } from 'vitest';
import { adminUrl } from '../../scripts/database.ts';
import { api } from '../../src/api/index.ts';
import type { ApiEnv } from '../../src/api/types.ts';
import { sign } from '../../src/services/signature.ts';
import type { Settings } from '../../src/settings.ts';

/** Each worker has its own, so two test files can run at the same time. */
export const testDatabase = `zuno_test_${process.env['VITEST_POOL_ID']}`;

const urlFor = (user?: string) => {
  const url = new URL(adminUrl);
  url.pathname = `/${testDatabase}`;
  if (user) url.username = url.password = user;
  return url.toString();
};

export const ownerUrl = urlFor();
/** The limited account the running store uses. */
export const storeUrl = urlFor('zuno_app');

export async function open(url: string) {
  const client = new Client({ connectionString: url });
  await client.connect();
  return client;
}

export const site = 'http://localhost:4321';
export const settings: Settings = {
  APP_ENV: 'local',
  SITE_URL: site,
  AUTH_SECRET: 'a-secret-used-only-by-tests-0123456789',
  DB: { connectionString: storeUrl },
  DB_CACHED: { connectionString: storeUrl },
};

const app = new Hono<ApiEnv>().route('/api', api);
async function request(path: string, options: RequestInit, env: Partial<Settings>) {
  // Cloudflare lets some work finish after the answer has gone out. Tests wait for it.
  const later: Promise<unknown>[] = [];
  const context = { waitUntil: (work: Promise<unknown>) => void later.push(work) };
  const response = await app.request(
    new Request(`${site}/api${path}`, { redirect: 'manual', ...options }),
    {},
    { ...settings, ...env },
    context as unknown as ExecutionContext,
  );
  await Promise.all(later);
  return response;
}

/**
 * Lets the store reach the laptop's stand-in for Razorpay, and the stand-in reach the store, with
 * no server running. `answer` can stand in the way to act out a fault.
 */
export function connectRazorpay(answer?: (path: string, options: RequestInit) => Response | null) {
  vi.stubGlobal('fetch', async (address: string | URL, options: RequestInit = {}) => {
    const { origin, pathname } = new URL(address);
    if (origin !== site) throw new Error(`Tests must not call ${origin}`);
    const path = pathname.replace(/^\/api/, '');
    return answer?.(path, options) ?? request(path, options, {});
  });
}

/** Razorpay tells the store something. */
export async function notify(raw: string, { secret = 'laptop', eventId = 'evt_1', signature = '' } = {}) {
  return fetch(`${site}/api/razorpay/notifications`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-razorpay-signature': signature || (await sign(raw, secret)),
      ...(eventId ? { 'x-razorpay-event-id': eventId } : {}),
    },
    body: raw,
  });
}

type Extra = {
  cookie?: string;
  ip?: string;
  origin?: string;
  env?: Partial<Settings>;
  method?: string;
  /** A photo, sent as it is instead of the JSON body. */
  content?: Uint8Array;
};

export function send(
  path: string,
  body: unknown,
  { cookie, ip = '10.0.0.1', origin = site, env = {}, method = 'POST', content }: Extra = {},
) {
  const headers: Record<string, string> = {
    'content-type': content ? 'image/jpeg' : 'application/json',
    'cf-connecting-ip': ip,
    origin,
  };
  if (cookie) headers['cookie'] = cookie;
  const sent = content ? new Uint8Array(content) : JSON.stringify(body);
  return request(path, { method, headers, body: sent }, env);
}

export const read = (path: string, cookie?: string, env: Partial<Settings> = {}) =>
  request(path, cookie ? { headers: { cookie } } : {}, env);

export const errorOf = async (response: Response) =>
  ((await response.json()) as { error: { code: string; message: string } }).error.code;

export async function lastCode(owner: Client, email: string) {
  const { rows } = await owner.query(
    'select subject from dev_emails where recipient = $1 order by created_at desc limit 1',
    [email.trim().toLowerCase()],
  );
  return (rows[0].subject as string).slice(0, 6);
}

/** Signs in with an emailed code and returns the cookies a browser would keep. */
export async function signIn(owner: Client, email: string) {
  const asked = await send('/login/code', { email });
  if (!asked.ok) throw new Error(`Asking for a code answered ${asked.status}`);
  const response = await send('/login/check', { email, code: await lastCode(owner, email) });
  if (!response.ok) throw new Error(`Checking the code answered ${response.status}`);
  const cookies = response.headers.getSetCookie();
  if (!cookies.every((cookie) => /HttpOnly/i.test(cookie) && /SameSite=Lax/i.test(cookie))) {
    throw new Error(`A sign-in cookie is not protected: ${cookies.join()}`);
  }
  return cookies.map((line) => line.split(';')[0]).join('; ');
}
