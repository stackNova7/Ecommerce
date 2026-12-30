import type { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connect } from '../../scripts/database.ts';
import { makeStaff } from '../../scripts/people.ts';
import { api } from '../../src/api/index.ts';
import type { Settings } from '../../src/settings.ts';
import { open, ownerUrl, storeUrl } from './helpers.ts';

const site = 'http://localhost:4321';
const settings: Settings = {
  APP_ENV: 'local',
  SITE_URL: site,
  AUTH_SECRET: 'a-secret-used-only-by-tests-0123456789',
  DB: { connectionString: storeUrl },
  DB_CACHED: { connectionString: storeUrl },
};

let owner: Client;
beforeAll(async () => {
  owner = await open(ownerUrl);
});
afterAll(() => owner.end());
beforeEach(() => owner.query('truncate rate_limits, dev_emails, verifications, users cascade'));

type Extra = { cookie?: string; ip?: string; origin?: string; env?: Partial<Settings> };
async function send(
  path: string,
  body: unknown,
  { cookie, ip = '10.0.0.1', origin = site, env = {} }: Extra = {},
) {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'cf-connecting-ip': ip,
    origin,
  };
  if (cookie) headers['cookie'] = cookie;
  return api.request(
    new Request(site + path, { method: 'POST', headers, body: JSON.stringify(body) }),
    {},
    { ...settings, ...env },
  );
}
const errorOf = async (response: Response) =>
  ((await response.json()) as { error: { code: string; message: string } }).error.code;
const stock = (cookie?: string) =>
  api.request(`${site}/admin/stock`, cookie ? { headers: { cookie } } : {}, settings);

async function lastCode(email: string) {
  const { rows } = await owner.query(
    'select subject from dev_emails where recipient = $1 order by created_at desc limit 1',
    [email.trim().toLowerCase()],
  );
  return (rows[0].subject as string).slice(0, 6);
}
async function signIn(email: string) {
  expect((await send('/login/code', { email })).status).toBe(200);
  const response = await send('/login/check', { email, code: await lastCode(email) });
  expect(response.status).toBe(200);
  const cookie = response.headers.getSetCookie();
  expect(cookie[0]).toMatch(/HttpOnly/i);
  expect(cookie[0]).toMatch(/SameSite=Lax/i);
  return cookie.map((line) => line.split(';')[0]).join('; ');
}
async function signedInWithNewestCode(email = 'asha@example.com') {
  return (await send('/login/check', { email, code: await lastCode(email) })).ok;
}
const wrong = (code: string) => (code === '111111' ? '222222' : '111111');

describe('sign in by email code', () => {
  it('signs in, makes the account once, and signs out', async () => {
    const cookie = await signIn('asha@example.com');
    await signIn(' Asha@Example.com ');
    expect((await owner.query('select email, email_verified from users')).rows).toEqual([
      { email: 'asha@example.com', email_verified: true },
    ]);

    expect(await errorOf(await stock(cookie))).toBe('staffOnly');
    expect((await send('/login/out', {}, { cookie })).status).toBe(200);
    expect(await errorOf(await stock(cookie))).toBe('signIn');
  });

  it('does not store the code in readable form', async () => {
    await send('/login/code', { email: 'asha@example.com' });
    const code = await lastCode('asha@example.com');
    const { rows } = await owner.query('select value from verifications');
    expect(rows).toHaveLength(1);
    expect(rows[0].value).not.toContain(code);
  });

  it('refuses a used code', async () => {
    const email = 'asha@example.com';
    await signIn(email);
    const again = await send('/login/check', { email, code: await lastCode(email) });
    expect([again.status, await errorOf(again)]).toEqual([400, 'wrongCode']);
  });

  it('stops after three wrong tries, even with the right code', async () => {
    const email = 'asha@example.com';
    await send('/login/code', { email });
    const code = await lastCode(email);
    for (let i = 0; i < 3; i++) {
      expect(await errorOf(await send('/login/check', { email, code: wrong(code) }))).toBe('wrongCode');
    }
    expect(await errorOf(await send('/login/check', { email, code }))).toBe('tooManyTries');
  });

  it('refuses an old code', async () => {
    const email = 'asha@example.com';
    await send('/login/code', { email });
    await owner.query("update verifications set expires_at = now() - interval '1 second'");
    expect(await errorOf(await send('/login/check', { email, code: await lastCode(email) }))).toBe('oldCode');
  });

  it('does not accept a code sent to someone else', async () => {
    await send('/login/code', { email: 'asha@example.com' });
    const code = await lastCode('asha@example.com');
    expect(await errorOf(await send('/login/check', { email: 'ravi@example.com', code }))).toBe('wrongCode');
  });

  it.each(['', 'asha', 'asha@', 'a b@example.com', 42, null])('refuses %j as an email', async (email) => {
    expect(await errorOf(await send('/login/code', { email }))).toBe('email');
  });
});

describe('limits', () => {
  it('sends one address at most five codes an hour, even all at once', async () => {
    const answers = await Promise.all(
      Array.from({ length: 9 }, (_, i) =>
        send('/login/code', { email: 'asha@example.com' }, { ip: `10.0.1.${i}` }),
      ),
    );
    expect(answers.filter((answer) => answer.status === 200)).toHaveLength(5);
    expect(answers.filter((answer) => answer.status === 429)).toHaveLength(4);
    // Requests in the same instant can share one email, but there are never more than five.
    const { rows } = await owner.query('select count(*)::int as sent from dev_emails');
    expect(rows[0].sent).toBeGreaterThan(0);
    expect(rows[0].sent).toBeLessThanOrEqual(5);
    // The newest code works, whichever request sent it.
    expect(await signedInWithNewestCode()).toBe(true);

    await owner.query("update rate_limits set window_start = now() - interval '61 minutes'");
    expect((await send('/login/code', { email: 'asha@example.com' })).status).toBe(200);
  });

  it('limits one visitor who asks for many people', async () => {
    const answers = [];
    for (let i = 0; i < 21; i++) answers.push(await send('/login/code', { email: `person${i}@example.com` }));
    expect(answers.slice(0, 20).every((answer) => answer.status === 200)).toBe(true);
    expect(answers[20]!.status).toBe(429);
  });
});

describe('protection', () => {
  it('refuses requests from other sites', async () => {
    const response = await send(
      '/login/code',
      { email: 'asha@example.com' },
      { origin: 'https://bad.example' },
    );
    expect([response.status, await errorOf(response)]).toEqual([403, 'request']);
  });

  it('keeps admin for staff who signed in within 12 hours', async () => {
    expect((await stock()).status).toBe(401);
    expect((await stock('zuno.session_token=made-up.value')).status).toBe(401);

    const cookie = await signIn('owner@example.com');
    expect((await stock(cookie)).status).toBe(403);

    const { client, db } = await connect(ownerUrl);
    await makeStaff(db, 'Owner@example.com', 'owner');
    await client.end();
    const allowed = await stock(cookie);
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get('cache-control')).toBe('private, no-store');
    expect(((await allowed.json()) as { items: unknown[] }).items).toHaveLength(8);

    await owner.query("update sessions set created_at = now() - interval '13 hours'");
    expect((await stock(cookie)).status).toBe(401);
  });

  it('lets the owner be added before their first sign-in', async () => {
    const { client, db } = await connect(ownerUrl);
    await makeStaff(db, 'new@example.com', 'packer');
    await client.end();
    expect((await stock(await signIn('new@example.com'))).status).toBe(200);
  });

  it('says so when an email cannot be sent, and never emails strangers from the test site', async () => {
    const response = await send(
      '/login/code',
      { email: 'stranger@example.com' },
      {
        env: { APP_ENV: 'test', TEST_EMAILS: 'friend@example.com' },
      },
    );
    expect([response.status, await errorOf(response)]).toEqual([502, 'emailNotSent']);
  });

  it('answers unknown addresses in the same error shape', async () => {
    const response = await api.request(`${site}/nothing`, {}, settings);
    expect([response.status, await errorOf(response)]).toEqual([404, 'notFoundTitle']);
  });
});
