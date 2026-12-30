import type { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { withDb } from '../../src/db/client.ts';
import { sendStockAlerts } from '../../src/services/stock-alerts.ts';
import { errorOf, open, ownerUrl, read, send, settings, signIn } from './helpers.ts';

let owner: Client;
beforeAll(async () => {
  owner = await open(ownerUrl);
});
afterAll(() => owner.end());
beforeEach(async () => {
  await owner.query('truncate rate_limits, dev_emails, verifications, users, stock_alerts cascade');
  await setStock('BTL-1L-MOS', 0);
});

const setStock = (sku: string, onHand: number) =>
  owner.query('update stock set on_hand = $2 where variant_id = (select id from variants where sku = $1)', [
    sku,
    onHand,
  ]);
const emails = async () => (await owner.query('select recipient, subject, body from dev_emails')).rows;
const run = () => withDb(settings.DB, (db) => sendStockAlerts(db, settings));

describe('saved products', () => {
  const slugs = async (cookie: string) =>
    ((await (await read('/wishlist', cookie)).json()) as { slugs: string[] }).slugs;

  it('are kept for each person', async () => {
    const asha = await signIn(owner, 'asha@example.com');
    const ravi = await signIn(owner, 'ravi@example.com');
    const save = (cookie: string, slug: string, saved: boolean) =>
      send('/wishlist', { slug, saved }, { cookie });
    expect((await save(asha, 'table-lamp', true)).status).toBe(200);
    expect((await save(asha, 'table-lamp', true)).status).toBe(200);
    expect((await save(asha, 'portable-speaker', true)).status).toBe(200);
    expect((await slugs(asha)).sort()).toEqual(['portable-speaker', 'table-lamp']);
    expect(await slugs(ravi)).toEqual([]);
    await save(ravi, 'table-lamp', false);
    await save(asha, 'portable-speaker', false);
    expect(await slugs(asha)).toEqual(['table-lamp']);
  });
  it('need a sign-in and a real product', async () => {
    expect((await read('/wishlist')).status).toBe(401);
    expect((await send('/wishlist', { slug: 'table-lamp', saved: true })).status).toBe(401);
    const cookie = await signIn(owner, 'asha@example.com');
    expect((await send('/wishlist', { slug: 'nothing', saved: true }, { cookie })).status).toBe(404);
    expect((await send('/wishlist', { slug: 'table-lamp' }, { cookie })).status).toBe(400);
  });
});

describe('back-in-stock emails', () => {
  const ask = (email: string, sku = 'BTL-1L-MOS') => send('/stock-alerts', { sku, email });

  it('go out once, only when the version is back', async () => {
    expect((await ask(' Asha@Example.com ')).status).toBe(200);
    expect((await ask('asha@example.com')).status).toBe(200);
    expect(await run()).toBe(0);
    await setStock('BTL-1L-MOS', 4);
    expect(await run()).toBe(1);
    expect(await run()).toBe(0);
    const sent = await emails();
    expect(sent).toHaveLength(1);
    expect(sent[0].recipient).toBe('asha@example.com');
    expect(sent[0].subject).toBe('Steel bottle, 1 litre (Moss) is back in stock');
    expect(sent[0].body).toContain('/p/steel-bottle-1-litre?v=BTL-1L-MOS');
    // Asking again after an email starts a new request.
    await ask('asha@example.com');
    expect(await run()).toBe(1);
  });
  it('are not sent twice when two runs overlap', async () => {
    for (let i = 0; i < 6; i++) await ask(`person${i}@example.com`);
    await setStock('BTL-1L-MOS', 4);
    const counts = await Promise.all([run(), run(), run()]);
    expect(counts.reduce((sum, count) => sum + count)).toBe(6);
    expect(new Set((await emails()).map((email) => email.recipient)).size).toBe(6);
  });
  it('leave room for sign-in codes and orders', async () => {
    await owner.query(`insert into stock_alerts (variant_id, email, sent_at)
      select v.id, 'old' || n || '@example.com', now() from variants v, generate_series(1, 97) n
      where v.sku = 'BTL-1L-MOS'`);
    for (let i = 0; i < 5; i++) await ask(`person${i}@example.com`);
    await setStock('BTL-1L-MOS', 4);
    expect(await run()).toBe(3);
    expect(await run()).toBe(0);
  });
  it('stop after three failures', async () => {
    await ask('asha@example.com');
    await setStock('BTL-1L-MOS', 4);
    const broken = { ...settings, APP_ENV: 'live' };
    for (let i = 0; i < 4; i++) await withDb(settings.DB, (db) => sendStockAlerts(db, broken));
    expect((await owner.query('select tries, sent_at from stock_alerts')).rows).toEqual([
      { tries: 3, sent_at: null },
    ]);
  });
  it('refuse a bad address, an unknown product and floods', async () => {
    expect(await errorOf(await ask('asha'))).toBe('email');
    expect((await ask('asha@example.com', 'NOPE')).status).toBe(404);
    const answers = [];
    for (let i = 0; i < 21; i++) answers.push((await ask(`p${i}@example.com`)).status);
    expect(answers.at(-1)).toBe(429);
  });
});

describe('Google sign-in', () => {
  const google = { GOOGLE_CLIENT_ID: 'test-id', GOOGLE_CLIENT_SECRET: 'test-secret' };

  it('is off until it is set up', async () => {
    expect((await send('/login/google', { next: '/account' })).status).toBe(404);
    expect((await read('/auth/callback/google?code=x&state=y')).status).toBe(404);
  });
  it('sends people to Google with our own return address', async () => {
    const answer = await send('/login/google', { next: '/p/table-lamp' }, { env: google });
    const url = new URL(((await answer.json()) as { url: string }).url);
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('client_id')).toBe('test-id');
    expect(url.searchParams.get('redirect_uri')).toBe('http://localhost:4321/api/auth/callback/google');
    expect(url.searchParams.get('state')).toBeTruthy();
    expect(url.searchParams.get('code_challenge')).toBeTruthy();
    expect(answer.headers.getSetCookie().join()).toMatch(/HttpOnly/i);
  });
  it('refuses an answer that was not asked for', async () => {
    const answer = await read('/auth/callback/google?code=x&state=forged', undefined, google);
    expect(answer.status).toBe(302);
    expect(answer.headers.get('location')).toMatch(/error/);
    expect(answer.headers.getSetCookie().join()).not.toContain('session_token');
    expect((await owner.query('select count(*)::int as n from sessions')).rows[0].n).toBe(0);
  });
});
