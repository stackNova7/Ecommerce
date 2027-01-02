import { afterAll, afterEach, beforeAll, beforeEach, vi } from 'vitest';
import type { Client } from 'pg';
import type { Cart } from '../../src/domain/cart.ts';
import { everyMinute } from '../../src/jobs.ts';
import type { OrderView } from '../../src/services/order-page.ts';
import type { PaymentWindow } from '../../src/services/payments.ts';
import type { Settings } from '../../src/settings.ts';
import { connectRazorpay, open, ownerUrl, read, send, settings } from './helpers.ts';

/* What the tests for checkout and for payments share. */

export let owner: Client;

/** Every test starts with no orders, 3 bottles, and 20 of everything else. */
export function startFresh() {
  beforeAll(async () => {
    owner = await open(ownerUrl);
    await owner.query('create temp table stock_before as select variant_id, on_hand from stock');
  });
  beforeEach(async () => {
    await clear();
    await owner.query('update stock set reserved = 0, on_hand = 20');
    await setStock(bottle, 3);
    connectRazorpay();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  afterAll(async () => {
    await clear();
    // Other test files expect the sample shop as it was.
    await owner.query(`update stock s set reserved = 0, on_hand = b.on_hand
      from stock_before b where b.variant_id = s.variant_id`);
    await owner.end();
  });
}

export const bottle = 'BTL-1L-SND';
export const notebooks = 'NTB-A5-3';

const clear = () =>
  owner.query(`truncate rate_limits, dev_emails, verifications, users, carts, coupons, orders, jobs,
    counters, payment_events, dev_razorpay cascade`);
export const setStock = (sku: string, onHand: number) =>
  owner.query('update stock set on_hand = $2 where variant_id = (select id from variants where sku = $1)', [
    sku,
    onHand,
  ]);
export const stockOf = async (sku: string) =>
  (
    await owner.query(
      'select on_hand - reserved as free, reserved from stock s join variants v on v.id = s.variant_id where sku = $1',
      [sku],
    )
  ).rows[0] as { free: number; reserved: number };
export const rows = async (query: string, ...values: unknown[]) => (await owner.query(query, values)).rows;

export const address = {
  name: 'Asha Rao',
  phone: '98765 43210',
  line1: '12, 4th Cross, Indiranagar',
  line2: null,
  city: 'Bengaluru',
  state: 'Karnataka',
  pincode: '560038',
};
/** A browser with things in its cart. Answers with its cookie. */
export async function shop(items: [sku: string, quantity: number][] = [[bottle, 1]], jar?: string) {
  for (const [sku, quantity] of items) {
    const answer = await send('/cart/items', { sku, quantity }, jar ? { cookie: jar } : {});
    if (!answer.ok) throw new Error(await answer.text());
    jar ??= answer.headers.getSetCookie()[0]!.split(';')[0]!;
  }
  return jar!;
}
export const cartOf = async (jar: string) =>
  ((await (await read('/cart', jar)).json()) as { cart: Cart }).cart;
export const totalFor = async (jar: string, pincode = address.pincode) => {
  const answer = await send('/cart/pincode', { pincode }, { cookie: jar, method: 'PUT' });
  return ((await answer.json()) as { cart: Cart }).cart.totalPaise;
};
export const newKey = () => crypto.randomUUID().replaceAll('-', '');
export async function press(jar: string, part: object = {}, env: Partial<Settings> = {}) {
  const totalPaise = await totalFor(jar);
  return send(
    '/checkout',
    { key: newKey(), email: 'Asha@Example.com', address, totalPaise, ...part },
    { cookie: jar, env },
  );
}
export type Placed = { number: string; payment: PaymentWindow | null };
export async function place(jar: string, part: object = {}): Promise<Placed & { payment: PaymentWindow }> {
  const answer = await press(jar, part);
  if (!answer.ok) throw new Error(await answer.text());
  return (await answer.json()) as Placed & { payment: PaymentWindow };
}
/** What the buttons of the payment window do. */
export async function pay({ payment }: { payment: PaymentWindow }, how: object = {}) {
  const answer = await send('/laptop-razorpay/pay', {
    orderId: payment.razorpayOrderId,
    succeeds: true,
    notify: false,
    ...how,
  });
  return (await answer.json()) as { paid: boolean; result: { paymentId: string; signature: string } };
}
export const bring = (number: string, result: object, jar: string) =>
  send(`/orders/${number}/payment`, result, { cookie: jar });
export const view = async (number: string, jar: string) =>
  ((await (await read(`/orders/${number}`, jar)).json()) as { order: OrderView }).order;
export const minute = (now = new Date()) => everyMinute(settings, now);
/** Lets time pass for one order, and a second more, as the database's clock may run a little late. */
export const age = (number: string, minutes: number) =>
  owner.query(
    `update orders set pay_by = pay_by - make_interval(mins => $2, secs => 1), check_at = check_at - make_interval(mins => $2, secs => 1),
       confirm_by = confirm_by - make_interval(mins => $2, secs => 1), remind_at = remind_at - make_interval(mins => $2, secs => 1),
       created_at = created_at - make_interval(mins => $2, secs => 1) where number = $1`,
    [number, minutes],
  );
export const story = async (number: string) =>
  (
    await rows(
      `select reason from order_events e join orders o on o.id = e.order_id where number = $1 order by e.created_at`,
      number,
    )
  ).map((row) => row.reason);
