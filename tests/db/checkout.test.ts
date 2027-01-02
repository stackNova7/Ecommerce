import { describe, expect, it } from 'vitest';
import { withDb } from '../../src/db/client.ts';
import { settlePayment, type Payment } from '../../src/db/queries/orders.ts';
import { errorOf, read, send, settings, signIn } from './helpers.ts';
import {
  address,
  age,
  bottle,
  bring,
  cartOf,
  minute,
  newKey,
  notebooks,
  owner,
  place,
  press,
  rows,
  setStock,
  shop,
  startFresh,
  stockOf,
  story,
  totalFor,
  view,
  type Placed,
} from './ordering.ts';

startFresh();

describe('placing an order', () => {
  it('keeps the pieces, copies the prices and asks for exactly the total that was shown', async () => {
    const jar = await shop([
      [bottle, 2],
      [notebooks, 1],
    ]);
    const { number, payment } = await place(jar);
    expect(number).toMatch(/^ZN\d{8}$/);
    const total = 2 * 129900 + 89900 + 4900;
    expect(payment).toMatchObject({ amountPaise: total, email: 'asha@example.com', phone: '9876543210' });
    expect(await stockOf(bottle)).toEqual({ free: 1, reserved: 2 });
    const [asked] = await rows('select content from dev_razorpay');
    expect(asked.content).toMatchObject({
      id: payment.razorpayOrderId,
      amount: total,
      notes: { order: number },
    });

    const order = await view(number, jar);
    expect(order).toMatchObject({ status: 'awaiting_payment', totalPaise: total, deliveryPaise: 4900 });
    expect(order.lines.map((line) => [line.sku, line.quantity, line.pricePaise])).toEqual([
      [bottle, 2, 129900],
      [notebooks, 1, 89900],
    ]);
    // Nothing is bought yet, so the cart stays as it was, and its own order does not make it smaller.
    const cart = await cartOf(jar);
    expect([cart.totalPaise, cart.lines.map((line) => line.wanted)]).toEqual([total, [null, null]]);
  });
  it('gives one order for a button pressed twice', async () => {
    const jar = await shop();
    const totalPaise = await totalFor(jar);
    const body = { key: newKey(), email: 'asha@example.com', address, totalPaise };
    const answers = await Promise.all([1, 2, 3].map(() => send('/checkout', body, { cookie: jar })));
    const placed = (await Promise.all(answers.map((answer) => answer.json()))) as Placed[];
    expect(new Set(placed.map((one) => one.number)).size).toBe(1);
    expect(new Set(placed.map((one) => one.payment!.razorpayOrderId)).size).toBe(1);
    expect(await stockOf(bottle)).toEqual({ free: 2, reserved: 1 });
    expect(await rows('select from orders')).toHaveLength(1);
  });
  it('sells the last piece once, however many people press at the same moment', async () => {
    await setStock(bottle, 1);
    const jars = await Promise.all(Array.from({ length: 20 }, () => shop()));
    const answers = await Promise.all(
      jars.map((jar, index) =>
        send(
          '/checkout',
          { key: newKey(), email: 'a@example.com', address, totalPaise: 134800 },
          { cookie: jar, ip: `10.1.0.${index}` },
        ),
      ),
    );
    const codes = await Promise.all(answers.map((answer) => (answer.ok ? 'placed' : errorOf(answer))));
    expect(codes.filter((code) => code === 'placed')).toHaveLength(1);
    expect(codes.filter((code) => code === 'cartChanged')).toHaveLength(19);
    expect(await stockOf(bottle)).toEqual({ free: 0, reserved: 1 });
  });
  it('never blocks shoppers who want the same things in another order', async () => {
    const jars = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        shop(
          index % 2
            ? [
                [notebooks, 1],
                ['BTL-1L-BLU', 1],
              ]
            : [
                ['BTL-1L-BLU', 1],
                [notebooks, 1],
              ],
        ),
      ),
    );
    // Twice each, so the second order also gives back what the first one kept.
    for (let round = 0; round < 2; round++) {
      const placed = await Promise.all(jars.map((jar) => press(jar)));
      expect(placed.map((answer) => answer.status)).toEqual(jars.map(() => 200));
    }
    expect((await stockOf(notebooks)).reserved).toBe(8);
  });
  it('stops when the total is no longer what the shopper saw', async () => {
    const jar = await shop([[notebooks, 1]]);
    const answer = await press(jar, { totalPaise: 100 });
    expect([answer.status, await errorOf(answer)]).toEqual([409, 'cartChanged']);
    expect(await rows('select from orders')).toHaveLength(0);
    expect((await stockOf(notebooks)).reserved).toBe(0);
  });
  it('explains what is missing', async () => {
    const jar = await shop();
    const fieldsOf = async (part: object) => {
      const answer = await press(jar, part);
      expect(answer.status).toBe(400);
      return ((await answer.json()) as { error: { fields: Record<string, string> } }).error.fields;
    };
    expect(await fieldsOf({ email: 'no', address: { ...address, phone: '12', city: '' } })).toEqual({
      email: 'Enter an email address, such as name@example.com.',
      'address.phone': 'Enter a 10-digit mobile number, such as 98765 43210.',
      'address.city': 'Please fill this in.',
    });
    expect(await fieldsOf({ address: { ...address, pincode: '110001', state: 'Delhi' } })).toEqual({
      'address.pincode': "We don't deliver to 110001 yet.",
    });
    expect(
      await errorOf(
        await send('/checkout', { key: newKey(), email: 'a@example.com', address, totalPaise: 1 }),
      ),
    ).toBe('cartEmpty');
  });
  it('lets a shopper go back and change the cart without waiting for their own pieces', async () => {
    const jar = await shop([[bottle, 3]]);
    const first = await place(jar);
    expect((await stockOf(bottle)).free).toBe(0);
    const line = (quantity: number) =>
      send(`/cart/items/${bottle}`, { quantity }, { cookie: jar, method: 'PUT' });
    expect((await line(2)).status).toBe(200);
    expect((await line(3)).status).toBe(200);
    // For everybody else they are gone.
    expect(await errorOf(await send('/cart/items', { sku: bottle }))).toBe('soldOut');
    await place(jar);
    expect((await stockOf(bottle)).reserved).toBe(3);
    expect(await story(first.number)).toEqual(['placed', 'replaced']);
  });
  it('is off while there are no keys, and refuses keys of the wrong kind', async () => {
    const jar = await shop();
    const online = { APP_ENV: 'test' };
    expect(await errorOf(await press(jar, {}, online))).toBe('checkoutClosed');
    const live = { ...online, RAZORPAY_KEY_ID: 'rzp_live_x', RAZORPAY_KEY_SECRET: 'x' };
    expect(await errorOf(await press(jar, {}, live))).toBe('checkoutClosed');
    const testOnLive = { APP_ENV: 'live', RAZORPAY_KEY_ID: 'rzp_test_x', RAZORPAY_KEY_SECRET: 'x' };
    expect(await errorOf(await press(jar, {}, testOnLive))).toBe('checkoutClosed');
    expect(
      (await send('/laptop-razorpay/pay', { orderId: 'x', succeeds: true }, { env: online })).status,
    ).toBe(404);
  });
  it('has a limit for one address', async () => {
    const jar = await shop();
    await owner.query(`insert into rate_limits values ('order:ip:10.0.0.1', 40, now())`);
    expect((await press(jar)).status).toBe(429);
  });
  it('orders with the email of the account and saves the address when asked', async () => {
    const jar = await signIn(owner, 'ravi@example.com');
    await shop([[bottle, 1]], jar);
    const { number } = await place(jar, { email: 'someone@example.com', saveAddress: true });
    expect((await view(number, jar)).email).toBe('ravi@example.com');
    const saved = (await (await read('/addresses', jar)).json()) as { addresses: object[] };
    expect(saved.addresses).toMatchObject([{ line1: address.line1, phone: '9876543210', isDefault: true }]);
  });
});

describe('a coupon in an order', () => {
  const make = (part: object = {}) =>
    rows(
      `insert into coupons (code, kind, value, starts_at, max_uses, max_per_person)
       values ('SAVE10', $1, $2, now() - interval '1 day', $3, $4)`,
      ...Object.values({ kind: 'percent', value: 10, maxUses: null, maxPerPerson: null, ...part }),
    );
  const use = (jar: string) => send('/cart/coupon', { code: 'SAVE10' }, { cookie: jar, method: 'PUT' });
  const uses = () => rows('select from coupon_uses');

  it('is shared over the lines to the last paisa and counts as used', async () => {
    await make();
    const jar = await shop([
      [bottle, 1],
      [notebooks, 1],
    ]);
    await use(jar);
    const { number, payment } = await place(jar);
    expect(payment.amountPaise).toBe(219800 - 21980 + 4900);
    const lines = await rows('select price_paise, discount_paise from order_items order by position');
    expect(lines.map((line) => line.discount_paise)).toEqual([12990, 8990]);
    expect(await view(number, jar)).toMatchObject({ couponCode: 'SAVE10', discountPaise: 21980 });
    expect(await uses()).toHaveLength(1);
    // An order nobody pays gives the coupon back.
    await age(number, 20);
    await minute();
    expect(await uses()).toHaveLength(0);
  });
  it('is refused for a guest whose email has used it, before anything is paid', async () => {
    await make({ maxPerPerson: 1 });
    const first = await shop([[notebooks, 1]]);
    await use(first);
    await place(first);
    const second = await shop([[notebooks, 1]]);
    await use(second);
    const answer = await press(second, { email: 'ASHA@example.com' });
    const { error } = (await answer.json()) as { error: { message: string } };
    expect(error.message).toBe('You have already used SAVE10. Remove the coupon to go on.');
    expect((await press(second, { email: 'other@example.com' })).status).toBe(200);
  });
  it('is used no more often than allowed when many press at once', async () => {
    await make({ maxUses: 2 });
    const jars = await Promise.all(Array.from({ length: 6 }, () => shop([[notebooks, 1]])));
    for (const jar of jars) await use(jar);
    const answers = await Promise.all(
      jars.map((jar, index) => press(jar, { email: `p${index}@example.com` })),
    );
    expect(answers.filter((answer) => answer.ok)).toHaveLength(2);
    expect(await uses()).toHaveLength(2);
  });
  it('that pays for everything needs no payment', async () => {
    await make({ value: 100 });
    await owner.query('update delivery_zones set charge_paise = 0 where charge_paise = 4900');
    try {
      const jar = await shop([[notebooks, 1]]);
      await use(jar);
      const { number, payment } = await place(jar);
      expect(payment).toBeNull();
      expect(await view(number, jar)).toMatchObject({
        status: 'confirmed',
        totalPaise: 0,
        hasInvoice: true,
      });
      const emails = await rows('select body from dev_emails');
      expect(emails).toHaveLength(1);
      expect(emails[0].body).toContain('Your coupon has paid for everything.');
      expect(emails[0].body).toContain('Delivery: ₹0\nTotal: ₹0');
      expect((await cartOf(jar)).count).toBe(0);
    } finally {
      await owner.query('update delivery_zones set charge_paise = 4900 where charge_paise = 0');
    }
  });
});

describe('who may open an order', () => {
  it('is the browser that placed it, for a day, and whoever signs in with its email', async () => {
    const jar = await shop();
    const { number } = await place(jar);
    const status = async (cookie?: string) => (await read(`/orders/${number}`, cookie)).status;
    expect(await status(jar)).toBe(200);
    expect(await status()).toBe(404);
    expect(await status(await shop([[notebooks, 1]]))).toBe(404);
    expect(await status(await signIn(owner, 'ravi@example.com'))).toBe(404);
    expect(await status(await signIn(owner, 'asha@example.com'))).toBe(200);
    expect((await read('/orders/ZN99999999', jar)).status).toBe(404);
    expect((await read("/orders/'--", jar)).status).toBe(404);
    await owner.query(`update orders set created_at = now() - interval '25 hours'`);
    expect(await status(jar)).toBe(404);
    expect((await bring(number, { paymentId: 'x', signature: 'x' }, jar)).status).toBe(404);
  });
});

describe('rules the database keeps for orders', () => {
  it('has no order whose parts do not add up', async () => {
    await place(await shop());
    await expect(owner.query('update orders set total_paise = total_paise - 1')).rejects.toThrow(
      'orders_total',
    );
    await expect(owner.query('update order_items set discount_paise = 999999')).rejects.toThrow(
      'order_items_discount',
    );
  });
  it('gives every order another number', async () => {
    const { rows: numbers } = await owner.query(
      `select count(distinct (seq::bigint * 61803399 + 14142135) % 100000000)::int as count from generate_series(1, 200000) seq`,
    );
    expect(numbers[0].count).toBe(200000);
  });
  it('moves an order only the way it may go', async () => {
    const placed = await place(await shop());
    const payment: Payment = {
      id: 'pay_x',
      orderId: placed.payment.razorpayOrderId,
      amountPaise: placed.payment.amountPaise,
      currency: 'USD',
      status: 'paid',
      method: null,
      error: null,
    };
    // The right number in the wrong currency is still the wrong amount.
    expect(await withDb(settings.DB, (db) => settlePayment(db, payment))).toBe('held');
    expect(await withDb(settings.DB, (db) => settlePayment(db, { ...payment, id: 'pay_y' }))).toBe('refund');
  });
});
