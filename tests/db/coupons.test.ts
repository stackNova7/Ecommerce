import type { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connect } from '../../scripts/database.ts';
import { makeStaff } from '../../scripts/people.ts';
import type { Cart } from '../../src/domain/cart.ts';
import { dayOf } from '../../src/domain/coupon-input.ts';
import type { StoredCoupon } from '../../src/db/queries/coupons.ts';
import { errorOf, open, ownerUrl, read, send, signIn } from './helpers.ts';

let owner: Client;
let cookie: string;
beforeAll(async () => {
  owner = await open(ownerUrl);
});
beforeEach(async () => {
  await owner.query('truncate rate_limits, dev_emails, verifications, users, carts, coupons, orders cascade');
  const { client, db } = await connect(ownerUrl);
  await makeStaff(db, 'coupons@example.com', 'owner');
  await client.end();
  cookie = await signIn(owner, 'coupons@example.com');
});
afterAll(async () => {
  await owner.query('truncate carts, coupons, orders cascade');
  await owner.end();
});

const day = (from: number) => dayOf(Date.now() + from * 86_400_000);
const input = (part: object = {}) => ({
  code: 'WELCOME10',
  kind: 'percent',
  value: 10,
  firstDay: day(-1),
  isActive: true,
  ...part,
});
const make = async (part: object = {}) => {
  const answer = await send('/admin/coupons', input(part), { cookie });
  if (!answer.ok) throw new Error(await answer.text());
  return ((await answer.json()) as { id: string }).id;
};
const change = (id: string, part: object) =>
  send(`/admin/coupons/${id}`, input(part), { cookie, method: 'PUT' });
const list = async () =>
  ((await (await read('/admin/coupons', cookie)).json()) as { coupons: StoredCoupon[] }).coupons;

/** A browser with one notebook set (₹899) in its cart. */
const fill = async (jar?: string) => {
  const answer = await send('/cart/items', { sku: 'NTB-A5-3' }, jar ? { cookie: jar } : {});
  return jar ?? answer.headers.getSetCookie()[0]!.split(';')[0]!;
};
const cartOf = async (response: Response) => ((await response.json()) as { cart: Cart }).cart;
const look = async (jar: string) => cartOf(await read('/cart', jar));
const use = (code: string, jar?: string, ip?: string) =>
  send('/cart/coupon', { code }, { method: 'PUT', ...(jar ? { cookie: jar } : {}), ...(ip ? { ip } : {}) });
const reasonOf = async (response: Response) =>
  ((await response.json()) as { error: { fields: Record<string, string> } }).error.fields['code'];
const useUp = (coupon: string, email: string, userId: string | null = null) =>
  owner.query(
    `with placed as (
       insert into orders (request_key, user_id, email, address, status, items_paise, discount_paise,
         delivery_paise, total_paise, days_min, days_max, pay_by, check_at)
       values (gen_random_uuid(), $2, $3, '{}', 'confirmed', 0, 0, 0, 0, 1, 2, now(), now()) returning id)
     insert into coupon_uses (order_id, coupon_id, user_id, email) select id, $1, $2, $3 from placed`,
    [coupon, userId, email],
  );

describe('a coupon in the cart', () => {
  it('takes money off the items and can be taken out', async () => {
    await make();
    const jar = await fill();
    const cart = await cartOf(await use(' welcome10 ', jar));
    expect(cart.coupon).toEqual({ code: 'WELCOME10', discountPaise: 8990, problem: null });
    expect(cart.totalPaise).toBe(89900 - 8990 + 4900);
    expect(await look(jar)).toEqual(cart);
    const without = await cartOf(await send('/cart/coupon', {}, { cookie: jar, method: 'DELETE' }));
    expect(without).toMatchObject({ coupon: null, totalPaise: 94800 });
  });
  it('waits for the smallest order and then counts', async () => {
    await make({ minimumPaise: 150000, capPaise: 10000 });
    const jar = await fill();
    expect((await cartOf(await use('WELCOME10', jar))).coupon).toEqual({
      code: 'WELCOME10',
      discountPaise: 0,
      problem: { kind: 'minimum', missingPaise: 60100 },
    });
    await fill(jar);
    expect((await look(jar)).coupon).toMatchObject({ discountPaise: 10000, problem: null });
  });
  it('is refused with the reason', async () => {
    const jar = await fill();
    const reason = async (part: object) => {
      const code = `CODE${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
      await make({ ...part, code });
      return (await reasonOf(await use(code, jar)))!.replace(code, 'X');
    };
    expect(await reasonOf(await use('NOTHING', jar))).toBe("We don't know this code. Check the spelling.");
    expect(await reasonOf(await use('?', jar))).toBe("We don't know this code. Check the spelling.");
    expect(await reason({ isActive: false })).toBe("We don't know this code. Check the spelling.");
    expect(await reason({ firstDay: day(2) })).toMatch(/^X works from /);
    expect(await reason({ firstDay: day(-5), lastDay: day(-2) })).toMatch(/^X ended on /);
    expect((await look(jar)).coupon).toBeNull();
    expect(await errorOf(await use('NOTHING'))).toBe('cartEmpty');
  });
  it('stops counting as soon as the owner changes it', async () => {
    const id = await make();
    const jar = await fill();
    await use('WELCOME10', jar);
    expect((await change(id, { kind: 'amount', value: 20000 })).status).toBe(200);
    expect((await look(jar)).coupon!.discountPaise).toBe(20000);
    await change(id, { isActive: false });
    expect(await look(jar)).toMatchObject({
      totalPaise: 94800,
      coupon: { discountPaise: 0, problem: { kind: 'unknown' } },
    });
  });
  it('keeps to its limits in total and for one person, also for earlier guest orders', async () => {
    const id = await make({ maxUses: 3, maxPerPerson: 1 });
    const asha = await signIn(owner, 'asha@example.com');
    const ravi = await signIn(owner, 'ravi@example.com');
    await fill(asha);
    await fill(ravi);
    await useUp(id, 'asha@example.com');
    expect(await reasonOf(await use('WELCOME10', asha))).toBe('You have already used WELCOME10.');
    expect((await use('WELCOME10', ravi)).status).toBe(200);
    const { rows } = await owner.query(`select id from users where email = 'ravi@example.com'`);
    await useUp(id, 'other@example.com', rows[0].id);
    expect((await look(ravi)).coupon!.problem).toEqual({ kind: 'used_by_you' });
    await useUp(id, 'third@example.com');
    const guest = await fill();
    expect(await reasonOf(await use('WELCOME10', guest))).toMatch(/used as often as it can be/);
    expect((await list())[0]!.uses).toBe(3);
  });
  it('comes along when the shopper signs in', async () => {
    await make();
    const guest = await fill();
    await use('WELCOME10', guest);
    const asha = await signIn(owner, 'asha@example.com');
    expect((await cartOf(await read('/cart', `${asha}; ${guest}`))).coupon!.code).toBe('WELCOME10');
    expect((await look(asha)).coupon!.code).toBe('WELCOME10');
  });
  it('cannot be found by trying codes, and right codes are not counted', async () => {
    await make();
    const jar = await fill();
    for (let i = 0; i < 35; i++) expect((await use('WELCOME10', jar)).status).toBe(200);
    for (let i = 0; i < 30; i++) expect((await use(`GUESS${i}`, jar)).status).toBe(400);
    expect((await use('GUESS99', jar)).status).toBe(429);
    expect((await use('WELCOME10', jar)).status).toBe(429);
    // Someone at another address is not held up.
    expect((await use('WELCOME10', jar, '10.0.0.2')).status).toBe(200);
  });
});

describe('coupons in admin', () => {
  it('are kept as typed, with days in India', async () => {
    const id = await make({ code: 'diwali 27', lastDay: day(3), minimumPaise: 50000, maxUses: 100 });
    const [coupon] = await list();
    expect(coupon).toMatchObject({ id, code: 'DIWALI27', minimumPaise: 50000, maxUses: 100, uses: 0 });
    expect([dayOf(coupon!.startsAt), dayOf(coupon!.endsAt! - 1)]).toEqual([day(-1), day(3)]);
    // The code stays, whatever is sent.
    await change(id, { code: 'OTHER', value: 25 });
    expect(await list()).toMatchObject([{ code: 'DIWALI27', value: 25, endsAt: null, maxUses: null }]);
  });
  it('explain what is wrong', async () => {
    await make();
    const fieldsOf = async (response: Response) =>
      ((await response.json()) as { error: { fields: Record<string, string> } }).error.fields;
    const taken = await send('/admin/coupons', input({ code: 'welcome10' }), { cookie });
    expect(taken.status).toBe(409);
    expect(await fieldsOf(taken)).toEqual({ code: 'Another coupon already has this code.' });
    const wrong = await send('/admin/coupons', input({ code: 'A', value: 200 }), { cookie });
    expect(Object.keys(await fieldsOf(wrong)).sort()).toEqual(['code', 'value']);
    const missing = '00000000-0000-4000-8000-000000000000';
    expect((await change(missing, {})).status).toBe(404);
  });
  it('are only for the owner', async () => {
    const id = await make();
    const shopper = await signIn(owner, 'asha@example.com');
    for (const [who, status] of [
      [undefined, 401],
      [shopper, 403],
    ] as const) {
      const as = who ? { cookie: who } : {};
      expect((await read('/admin/coupons', who)).status).toBe(status);
      expect((await send('/admin/coupons', input({ code: 'FREE100' }), as)).status).toBe(status);
      expect((await send(`/admin/coupons/${id}`, input(), { ...as, method: 'PUT' })).status).toBe(status);
    }
    expect(await list()).toHaveLength(1);
  });
});
