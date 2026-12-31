import type { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Cart } from '../../src/domain/cart.ts';
import { withDb } from '../../src/db/client.ts';
import { deleteOldCarts } from '../../src/db/queries/cart.ts';
import { errorOf, open, ownerUrl, read, send, settings, signIn } from './helpers.ts';

let owner: Client;
beforeAll(async () => {
  owner = await open(ownerUrl);
});
beforeEach(async () => {
  await owner.query('truncate rate_limits, dev_emails, verifications, users, carts cascade');
  await setStock('BTL-1L-BLU', 24);
  await setStock('BTL-1L-SND', 3);
});
afterAll(async () => {
  await owner.query('truncate carts cascade');
  await owner.end();
});

const setStock = (sku: string, onHand: number) =>
  owner.query('update stock set on_hand = $2 where variant_id = (select id from variants where sku = $1)', [
    sku,
    onHand,
  ]);
const setPrice = (sku: string, paise: number) =>
  owner.query('update variants set price_paise = $2 where sku = $1', [sku, paise]);

const cartOf = async (response: Response) => {
  if (!response.ok) throw new Error(`Answered ${response.status}: ${await response.text()}`);
  return ((await response.json()) as { cart: Cart }).cart;
};
/** The cart cookie a browser would keep from an answer. */
const kept = (response: Response) =>
  response.headers
    .getSetCookie()
    .find((line) => line.startsWith('zuno.cart='))
    ?.split(';')[0];
const add = (sku: string, quantity = 1, cookie?: string, pincode?: string) =>
  send('/cart/items', { sku, quantity, ...(pincode ? { pincode } : {}) }, cookie ? { cookie } : {});
const change = (sku: string, quantity: number, cookie?: string) =>
  send(`/cart/items/${sku}`, { quantity }, { method: 'PUT', ...(cookie ? { cookie } : {}) });
const look = async (cookie?: string) => cartOf(await read('/cart', cookie));
const inside = (cart: Cart) => cart.lines.map((line) => [line.sku, line.quantity]);
const count = async (table: string) =>
  (await owner.query(`select count(*)::int as n from ${table}`)).rows[0].n as number;

describe('a cart in a browser', () => {
  it('starts with the first thing added, and not before', async () => {
    const empty = await read('/cart');
    expect(empty.headers.getSetCookie()).toEqual([]);
    expect(empty.headers.get('cache-control')).toBe('private, no-store');
    expect((await cartOf(empty)).count).toBe(0);
    expect(await count('carts')).toBe(0);

    const added = await add('BTL-1L-BLU', 2, undefined, '560 001');
    const line = added.headers.getSetCookie()[0]!;
    expect(line).toMatch(/HttpOnly/i);
    expect(line).toMatch(/SameSite=Lax/i);
    expect(line).not.toMatch(/Secure/i);
    const cart = await cartOf(added);
    expect(inside(cart)).toEqual([['BTL-1L-BLU', 2]]);
    expect(cart).toMatchObject({ pincode: '560001', itemsPaise: 259800, totalPaise: 264700 });
    expect(cart.lines[0]!.picture!.alt).toMatch(/blue/i);
    expect(await look(kept(added))).toEqual(cart);
  });
  it('is only sent safely once the store is online', async () => {
    const online = { SITE_URL: 'https://zuno.example' };
    const added = await send('/cart/items', { sku: 'BTL-1L-BLU' }, { env: online });
    expect(added.headers.getSetCookie()[0]).toMatch(/Secure/i);
  });
  it('keeps the token secret: only its hash is stored', async () => {
    const cookie = kept(await add('BTL-1L-BLU'))!;
    const { rows } = await owner.query('select token_hash from carts');
    expect(rows[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(cookie).not.toContain(rows[0].token_hash);
    // The stored value opens nothing.
    expect((await look(`zuno.cart=${rows[0].token_hash}`)).count).toBe(0);
  });
  it('belongs to one browser', async () => {
    const asha = kept(await add('BTL-1L-BLU'));
    const ravi = kept(await add('NTB-A5-3'));
    expect(inside(await look(asha))).toEqual([['BTL-1L-BLU', 1]]);
    expect(inside(await look(ravi))).toEqual([['NTB-A5-3', 1]]);
    expect(inside(await cartOf(await change('BTL-1L-BLU', 0, ravi)))).toEqual([['NTB-A5-3', 1]]);
    expect((await look(asha)).count).toBe(1);
    expect((await look()).count).toBe(0);
  });
  it('adds up, changes and takes out', async () => {
    const cookie = kept(await add('BTL-1L-BLU', 2));
    expect(inside(await cartOf(await add('BTL-1L-BLU', 3, cookie)))).toEqual([['BTL-1L-BLU', 5]]);
    await add('NTB-A5-3', 1, cookie);
    expect(inside(await cartOf(await change('BTL-1L-BLU', 1, cookie)))).toEqual([
      ['BTL-1L-BLU', 1],
      ['NTB-A5-3', 1],
    ]);
    expect(inside(await cartOf(await change('BTL-1L-BLU', 0, cookie)))).toEqual([['NTB-A5-3', 1]]);
    expect((await change('BTL-1L-BLU', 2, cookie)).status).toBe(404);
  });
  it('holds no more than there is, even when presses arrive together', async () => {
    const cookie = kept(await add('BTL-1L-SND'));
    const answers = await Promise.all(Array.from({ length: 5 }, () => add('BTL-1L-SND', 1, cookie)));
    expect(answers.filter((answer) => answer.ok)).toHaveLength(2);
    expect(inside(await look(cookie))).toEqual([['BTL-1L-SND', 3]]);
    const refused = await change('BTL-1L-SND', 4, cookie);
    expect(refused.status).toBe(409);
    expect(await errorOf(refused)).toBe('onlyLeft');
    expect(await errorOf(await add('BTL-1L-BLU', 10, cookie).then(() => add('BTL-1L-BLU', 1, cookie)))).toBe(
      'mostPerItem',
    );
  });
  it('leaves out pieces that others have reserved', async () => {
    await owner.query(
      `update stock set reserved = 2 where variant_id = (select id from variants where sku = 'BTL-1L-SND')`,
    );
    try {
      expect(await errorOf(await add('BTL-1L-SND', 2))).toBe('onlyLeft');
      expect((await add('BTL-1L-SND')).status).toBe(200);
    } finally {
      await owner.query('update stock set reserved = 0');
    }
  });
  it('refuses what cannot be bought', async () => {
    expect(await errorOf(await add('BTL-1L-MOS'))).toBe('soldOut');
    expect((await add('NOPE')).status).toBe(404);
    expect((await add('BTL-1L-BLU', 0)).status).toBe(400);
    expect((await add('BTL-1L-BLU', 11)).status).toBe(400);
    expect((await add('BTL-1L-BLU', 1.5)).status).toBe(400);
    expect((await change('BTL-1L-BLU', 1)).status).toBe(404);
    // A price sent by the browser changes nothing.
    const cheap = await send('/cart/items', { sku: 'BTL-1L-BLU', pricePaise: 1, price: 1 });
    expect((await cartOf(cheap)).itemsPaise).toBe(129900);
  });
  it('follows prices and stock that change later', async () => {
    const cookie = kept(await add('BTL-1L-SND', 3));
    await add('NTB-A5-3', 1, cookie);
    const { rows } = await owner.query(`select price_paise from variants where sku = 'BTL-1L-SND'`);
    const before = rows[0].price_paise as number;
    await setPrice('BTL-1L-SND', before - 10000);
    await setStock('BTL-1L-SND', 2);
    try {
      const cart = await look(cookie);
      expect(cart.lines[0]).toMatchObject({ quantity: 2, wanted: 3, wasPaise: before });
      await setStock('BTL-1L-SND', 0);
      const later = await look(cookie);
      expect(later.unavailable.map((line) => [line.sku, line.onSale])).toEqual([['BTL-1L-SND', true]]);
      expect(later.count).toBe(1);
      await owner.query(`update products set status = 'archived' where slug = 'steel-bottle-1-litre'`);
      expect((await look(cookie)).unavailable[0]!.onSale).toBe(false);
      expect((await cartOf(await change('BTL-1L-SND', 0, cookie))).unavailable).toEqual([]);
    } finally {
      await owner.query(`update products set status = 'live' where slug = 'steel-bottle-1-litre'`);
      await setPrice('BTL-1L-SND', before);
    }
  });
  it('remembers the pincode', async () => {
    const choose = (pincode: string, cookie?: string) =>
      send('/cart/pincode', { pincode }, { method: 'PUT', ...(cookie ? { cookie } : {}) });
    const cookie = kept(await add('BTL-1L-BLU', 1, undefined, '560001'));
    expect((await cartOf(await choose('570001', cookie))).totalPaise).toBe(136800);
    expect((await look(cookie)).pincode).toBe('570001');
    expect((await cartOf(await choose('110001', cookie))).delivery.status).toBe('not_served');
    expect(await errorOf(await choose('5600', cookie))).toBe('pincode');
    await cartOf(await choose('560001'));
    expect(await count('carts')).toBe(1);
  });
  it('stops floods and changes sent by other sites', async () => {
    const other = await send('/cart/items', { sku: 'BTL-1L-BLU' }, { origin: 'https://bad.example' });
    expect(other.status).toBe(403);
    await owner.query(`insert into rate_limits values ('cart-new:ip:10.0.0.9', 300, now())`);
    const flood = await send('/cart/items', { sku: 'BTL-1L-BLU' }, { ip: '10.0.0.9' });
    expect(flood.status).toBe(429);
    expect(await count('carts')).toBe(0);
  });
  it('is deleted 60 days after the last change', async () => {
    const old = kept(await add('BTL-1L-BLU'));
    const cookie = await signIn(owner, 'asha@example.com');
    await add('BTL-1L-BLU', 1, cookie);
    await owner.query(`update carts set updated_at = now() - interval '61 days'`);
    const fresh = kept(await add('NTB-A5-3'));
    expect(await withDb(settings.DB, deleteOldCarts)).toBe(1);
    expect((await look(old)).count).toBe(0);
    expect((await look(fresh)).count).toBe(1);
    expect((await look(cookie)).count).toBe(1);
    // The browser may still hold the old token. It simply starts again.
    expect((await cartOf(await add('NTB-A5-3', 2, old))).count).toBe(2);
  });
});

describe('a cart after signing in', () => {
  it('follows the person to every device', async () => {
    const phone = await signIn(owner, 'asha@example.com');
    const added = await add('BTL-1L-BLU', 2, phone);
    expect(kept(added)).toBeUndefined();
    const laptop = await signIn(owner, 'asha@example.com');
    expect(inside(await look(laptop))).toEqual([['BTL-1L-BLU', 2]]);
    const ravi = await signIn(owner, 'ravi@example.com');
    expect((await look(ravi)).count).toBe(0);
  });
  it('takes in what the browser held, once', async () => {
    const session = await signIn(owner, 'asha@example.com');
    await add('BTL-1L-BLU', 2, session, '570001');
    await add('NTB-A5-3', 5, session);

    const guest = kept(await add('BTL-1L-BLU', 4, undefined, '560001'))!;
    await add('NTB-A5-3', 1, guest);
    await add('BTL-1L-SND', 1, guest);
    const both = `${session}; ${guest}`;

    // Several parts of a page may ask at the same moment.
    const answers = await Promise.all([read('/cart', both), read('/cart', both), read('/cart', both)]);
    for (const answer of answers) {
      expect(answer.headers.getSetCookie().join()).toMatch(/zuno\.cart=;.*Max-Age=0/i);
    }
    const cart = await look(session);
    expect(Object.fromEntries(inside(cart))).toEqual({ 'BTL-1L-BLU': 4, 'NTB-A5-3': 5, 'BTL-1L-SND': 1 });
    expect(cart.pincode).toBe('560001');
    expect(await count('carts')).toBe(1);
    // After signing out, the browser holds nothing of that person.
    expect((await look(guest)).count).toBe(0);
  });
  it('starts from the browser cart for a new person, also when the first step is adding', async () => {
    const guest = kept(await add('BTL-1L-BLU', 2))!;
    const session = await signIn(owner, 'new@example.com');
    const cart = await cartOf(await add('BTL-1L-BLU', 1, `${session}; ${guest}`));
    expect(inside(cart)).toEqual([['BTL-1L-BLU', 3]]);
  });
  it('is not lost to a session that has ended', async () => {
    const guest = kept(await add('BTL-1L-BLU', 2))!;
    const session = await signIn(owner, 'asha@example.com');
    await owner.query('delete from sessions');
    expect((await look(`${session}; ${guest}`)).count).toBe(2);
  });
});
