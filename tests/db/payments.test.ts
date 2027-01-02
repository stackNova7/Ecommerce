import { describe, expect, it, vi } from 'vitest';
import { connect } from '../../scripts/database.ts';
import { makeStaff } from '../../scripts/people.ts';
import type { OrderView } from '../../src/services/order-page.ts';
import { sign } from '../../src/services/signature.ts';
import { connectRazorpay, errorOf, ownerUrl, site } from './helpers.ts';
import {
  age,
  bottle,
  bring,
  cartOf,
  minute,
  notebooks,
  owner,
  pay,
  place,
  press,
  rows,
  setStock,
  shop,
  startFresh,
  stockOf,
  story,
  view,
  type Placed,
} from './ordering.ts';

startFresh();

describe('paying', () => {
  it('is confirmed by what the browser brings back, and empties the cart', async () => {
    const jar = await shop([[bottle, 2]]);
    const placed = await place(jar);
    const { result } = await pay(placed);
    const answer = await bring(placed.number, result, jar);
    const { order } = (await answer.json()) as { order: OrderView };
    expect(order).toMatchObject({ status: 'confirmed', payment: null, refund: null });
    expect(await stockOf(bottle)).toEqual({ free: 1, reserved: 2 });
    const cart = await cartOf(jar);
    expect([...cart.lines, ...cart.unavailable]).toEqual([]);
    expect(await story(placed.number)).toEqual(['placed', 'paid']);
  });
  it('is confirmed by a notification when the browser has been closed', async () => {
    const jar = await shop();
    const placed = await place(jar);
    await pay(placed, { notify: true });
    expect((await view(placed.number, jar)).status).toBe('confirmed');
    const [event] = await rows('select type, content, processed_at from payment_events');
    expect(event.processed_at).not.toBeNull();
    // Razorpay sends the shopper's email and phone along. The store does not keep them twice.
    expect(JSON.stringify(event)).not.toMatch(/not-kept|9999999999/);
    // Only the email about the order is left, and the timed job sends it.
    expect(await rows('select type from jobs')).toEqual([{ type: 'confirmation_email' }]);
    await minute();
    expect(await rows('select from jobs')).toHaveLength(0);
  });
  it('is confirmed by asking Razorpay when nobody told us, 5 minutes later', async () => {
    const jar = await shop();
    const placed = await place(jar);
    await pay(placed);
    await minute();
    expect((await rows('select status from orders'))[0].status).toBe('awaiting_payment');
    await age(placed.number, 5);
    await minute();
    expect((await rows('select status from orders'))[0].status).toBe('confirmed');
    expect(await story(placed.number)).toEqual(['placed', 'paid']);
  });
  it('counts once, whoever brings the news and however often', async () => {
    const jar = await shop();
    const placed = await place(jar);
    const { result } = await pay(placed, { notify: true });
    await Promise.all([1, 2, 3].map(() => bring(placed.number, result, jar)));
    expect(await rows('select from payments')).toHaveLength(1);
    expect(await rows('select from refunds')).toHaveLength(0);
    expect(await story(placed.number)).toEqual(['placed', 'paid']);
    expect((await stockOf(bottle)).reserved).toBe(1);
  });
  it('is refused without the right signature, or with one from another order', async () => {
    const jar = await shop();
    const cheap = await place(jar);
    const { result } = await pay(cheap);
    const dear = await place(await shop([[notebooks, 5]], jar));
    for (const wrong of [
      result,
      { ...result, signature: '0'.repeat(64) },
      { ...result, signature: 'short' },
      { ...result, signature: await sign(`${dear.payment.razorpayOrderId}|${result.paymentId}`, 'guess') },
    ]) {
      expect(await errorOf(await bring(dear.number, wrong, jar))).toBe('paymentNotProven');
    }
    expect((await view(dear.number, jar)).status).toBe('awaiting_payment');
  });
  it('can be tried again after the bank says no', async () => {
    const jar = await shop();
    const placed = await place(jar);
    await pay(placed, { succeeds: false, notify: true });
    const waiting = await view(placed.number, jar);
    expect([waiting.status, waiting.payment?.razorpayOrderId]).toEqual([
      'awaiting_payment',
      placed.payment.razorpayOrderId,
    ]);
    const { result } = await pay(placed);
    await bring(placed.number, result, jar);
    expect(await rows('select status, error from payments order by status')).toEqual([
      { status: 'failed', error: 'Your payment was declined by the bank.' },
      { status: 'paid', error: null },
    ]);
  });
  it('gives the pieces back when Razorpay does not answer at the start', async () => {
    connectRazorpay((path) => (path.endsWith('/v1/orders') ? new Response('', { status: 503 }) : null));
    const jar = await shop();
    const answer = await press(jar);
    expect([answer.status, await errorOf(answer)]).toEqual([502, 'paymentOff']);
    expect(await stockOf(bottle)).toEqual({ free: 3, reserved: 0 });
    connectRazorpay();
    expect((await press(jar)).status).toBe(200);
  });
  it('holds an order with the wrong amount and tells the owner', async () => {
    const { client, db } = await connect(ownerUrl);
    await makeStaff(db, 'boss@example.com', 'owner');
    await client.end();
    const jar = await shop();
    const placed = await place(jar);
    await owner.query(
      `update dev_razorpay set content = jsonb_set(content, '{amount}', '100') where id = $1`,
      [placed.payment.razorpayOrderId],
    );
    await pay(placed, { notify: true });
    expect((await view(placed.number, jar)).status).toBe('held');
    expect((await stockOf(bottle)).reserved).toBe(1);
    await minute();
    const [email] = await rows(`select * from dev_emails where recipient = 'boss@example.com'`);
    expect(email.subject).toBe(`Order ${placed.number} needs you: wrong amount paid`);
    expect(email.body).toContain('costs ₹1,348, but Razorpay reports a payment of ₹1');
  });
});

describe('an unpaid order', () => {
  it('frees its pieces after 15 minutes', async () => {
    const jar = await shop([[bottle, 3]]);
    const { number } = await place(jar);
    await age(number, 14);
    await minute();
    expect((await stockOf(bottle)).free).toBe(0);
    await age(number, 1);
    await minute();
    expect(await stockOf(bottle)).toEqual({ free: 3, reserved: 0 });
    expect(await story(number)).toEqual(['placed', 'not_paid']);
    expect(await view(number, jar)).toMatchObject({ status: 'expired', payment: null });
    expect((await cartOf(jar)).count).toBe(3);
  });
  it('shows the truth to whoever opens it, also when the timed job has not run', async () => {
    const jar = await shop();
    const placed = await place(jar);
    await pay(placed);
    await age(placed.number, 20);
    expect((await view(placed.number, jar)).status).toBe('confirmed');
  });
  it('waits a little while Razorpay is silent, but not for ever', async () => {
    const jar = await shop();
    const { number } = await place(jar);
    connectRazorpay((path) => (path.endsWith('/payments') ? new Response('', { status: 500 }) : null));
    await age(number, 15);
    await minute();
    expect((await rows('select status from orders'))[0].status).toBe('awaiting_payment');
    await age(number, 15);
    await minute();
    expect((await rows('select status from orders'))[0].status).toBe('expired');
  });
  it('is confirmed when it is paid late and the pieces are still there', async () => {
    const jar = await shop();
    const placed = await place(jar);
    await age(placed.number, 20);
    await minute();
    expect((await stockOf(bottle)).reserved).toBe(0);
    await pay(placed, { notify: true });
    expect((await view(placed.number, jar)).status).toBe('confirmed');
    expect((await stockOf(bottle)).reserved).toBe(1);
    expect(await story(placed.number)).toEqual(['placed', 'not_paid', 'paid_late']);
  });
  it('is paid back when it is paid late and the pieces are gone', async () => {
    const jar = await shop();
    const placed = await place(jar);
    await age(placed.number, 20);
    await minute();
    await setStock(bottle, 0);
    await pay(placed, { notify: true });
    expect(await view(placed.number, jar)).toMatchObject({
      status: 'expired',
      refund: { amountPaise: 134800, reason: 'sold_out', sentAt: null },
    });
    await minute();
    await minute();
    const { refund } = await view(placed.number, jar);
    expect(refund!.sentAt).toBeGreaterThan(0);
    const [sent] = await rows(`select content from dev_razorpay where id like 'rfnd%'`);
    expect(sent.content.amount).toBe(134800);
    const [email] = await rows('select * from dev_emails');
    expect(email).toMatchObject({
      recipient: 'asha@example.com',
      subject: '₹1,348 is on its way back to you',
    });
    expect(await rows('select from jobs')).toHaveLength(0);
  });
  it('is paid back when the shopper has bought again since', async () => {
    const jar = await shop();
    const old = await place(jar);
    const next = await place(jar);
    await bring(next.number, (await pay(next)).result, jar);
    await pay(old, { notify: true });
    expect(await view(old.number, jar)).toMatchObject({
      status: 'expired',
      refund: { reason: 'ordered_again' },
    });
    expect((await view(next.number, jar)).status).toBe('confirmed');
    expect((await stockOf(bottle)).reserved).toBe(1);
  });
  it('is forgotten after 90 days, with the address in it', async () => {
    const jar = await shop();
    const placed = await place(jar);
    await pay(placed, { succeeds: false });
    await age(placed.number, 20);
    await minute();
    expect(await rows('select from payments')).toHaveLength(1);
    const night = new Date('2027-01-01T21:30:00Z');
    await minute(night);
    expect(await rows('select from orders')).toHaveLength(1);
    await owner.query(`update orders set updated_at = now() - interval '91 days'`);
    await minute(night);
    expect(await rows('select from orders')).toHaveLength(0);
    expect(await rows('select from payments')).toHaveLength(0);
  });
});

describe('notifications', () => {
  const news = (payment: object, event = 'payment.captured') =>
    JSON.stringify({ entity: 'event', event, payload: { payment: { entity: payment } } });
  async function notify(raw: string, { secret = 'laptop', eventId = 'evt_1', signature = '' } = {}) {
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
  const entity = ({ payment }: Placed, part: object = {}) => ({
    id: 'pay_1',
    order_id: payment!.razorpayOrderId,
    amount: payment!.amountPaise,
    currency: 'INR',
    status: 'captured',
    method: 'card',
    ...part,
  });

  it('count only with the right signature on the exact message', async () => {
    const placed = await place(await shop());
    const raw = news(entity(placed));
    expect((await notify(raw, { secret: 'guess' })).status).toBe(400);
    expect((await notify(raw, { signature: 'x' })).status).toBe(400);
    expect((await notify(`${raw} `, { signature: await sign(raw, 'laptop') })).status).toBe(400);
    expect(await rows('select from payment_events')).toHaveLength(0);
    expect((await notify(raw)).status).toBe(200);
    expect((await rows('select status from orders'))[0].status).toBe('confirmed');
  });
  it('that come twice, also with a new id, change nothing', async () => {
    const placed = await place(await shop());
    const raw = news(entity(placed));
    for (const eventId of ['evt_1', 'evt_1', 'evt_2'])
      expect((await notify(raw, { eventId })).status).toBe(200);
    await notify(news(entity(placed), 'order.paid'), { eventId: '' });
    expect(await story(placed.number)).toEqual(['placed', 'paid']);
    expect(await rows('select from payment_events')).toHaveLength(3);
    expect(await rows('select from refunds')).toHaveLength(0);
  });
  it('in the wrong order never make a paid order unpaid', async () => {
    const placed = await place(await shop());
    await notify(news(entity(placed)), { eventId: 'evt_1' });
    await notify(news(entity(placed, { status: 'failed' }), 'payment.failed'), { eventId: 'evt_2' });
    expect(await rows('select status from orders')).toEqual([{ status: 'confirmed' }]);
    expect(await rows('select status from payments')).toEqual([{ status: 'paid' }]);
  });
  it('turn a failed try into a paid one when the bank changes its mind', async () => {
    const placed = await place(await shop());
    await notify(news(entity(placed, { status: 'failed' }), 'payment.failed'), { eventId: 'evt_1' });
    await notify(news(entity(placed)), { eventId: 'evt_2' });
    expect(await rows('select status from orders')).toEqual([{ status: 'confirmed' }]);
  });
  it('about other things are accepted and left alone', async () => {
    await notify(news({ id: 'x' }, 'invoice.paid'));
    await notify(JSON.stringify(null), { eventId: 'evt_2' });
    const stranger = { id: 'pay_9', order_id: 'order_other', amount: 1, currency: 'INR', status: 'captured' };
    expect((await notify(news(stranger), { eventId: 'evt_3' })).status).toBe(200);
    expect(await rows('select from payments')).toHaveLength(0);
    expect(await rows('select from jobs')).toHaveLength(0);
  });
  it('are finished by the timed job when the store stumbles over them', async () => {
    const placed = await place(await shop());
    await owner.query('alter table payments rename to payments_away');
    try {
      expect((await notify(news(entity(placed)))).status).toBe(200);
    } finally {
      await owner.query('alter table payments_away rename to payments');
    }
    expect(await rows('select status from orders')).toEqual([{ status: 'awaiting_payment' }]);
    await minute();
    expect(await rows('select status from orders')).toEqual([{ status: 'awaiting_payment' }]);
    await owner.query('update jobs set run_at = now()');
    await minute();
    expect(await rows('select status from orders')).toEqual([{ status: 'confirmed' }]);
  });
  it('that stop coming are reported to the owner once a day', async () => {
    const { client, db } = await connect(ownerUrl);
    await makeStaff(db, 'boss@example.com', 'owner');
    await client.end();
    for (let i = 0; i < 2; i++) {
      const placed = await place(await shop([[notebooks, 1]]));
      await pay(placed);
      await age(placed.number, 5);
      await minute();
    }
    const emails = await rows(`select subject from dev_emails where recipient = 'boss@example.com'`);
    expect(emails).toEqual([{ subject: "Razorpay's notifications do not reach the store" }]);
  });
});

describe('a refund', () => {
  const twice = async () => {
    const jar = await shop();
    const placed = await place(jar);
    await pay(placed, { notify: true });
    await pay(placed, { notify: true });
    return { jar, placed };
  };
  it('goes out by itself for a second payment, and the order stays', async () => {
    const { jar, placed } = await twice();
    await minute();
    expect(await view(placed.number, jar)).toMatchObject({
      status: 'confirmed',
      refund: { reason: 'paid_twice', amountPaise: 134800 },
    });
    expect(await rows(`select from dev_razorpay where id like 'rfnd%'`)).toHaveLength(1);
  });
  it('is sent once, even when the first answer got lost', async () => {
    await twice();
    let lose = true;
    connectRazorpay();
    const real = fetch;
    vi.stubGlobal('fetch', async (...call: Parameters<typeof fetch>) => {
      const answer = await real(...call);
      if (lose && String(call[0]).endsWith('/refund')) throw new Error('The line went dead');
      return answer;
    });
    await minute();
    expect(await rows(`select status from refunds`)).toEqual([{ status: 'waiting' }]);
    lose = false;
    await owner.query('update jobs set run_at = now()');
    await minute();
    expect(await rows(`select status from refunds`)).toEqual([{ status: 'sent' }]);
    expect(await rows(`select from dev_razorpay where id like 'rfnd%'`)).toHaveLength(1);
  });
  it('is handed to the owner after 8 tries', async () => {
    const { client, db } = await connect(ownerUrl);
    await makeStaff(db, 'boss@example.com', 'owner');
    await client.end();
    await twice();
    connectRazorpay((path) =>
      path.endsWith('/refund')
        ? Response.json(
            { error: { description: 'Your account does not have enough balance.' } },
            { status: 400 },
          )
        : null,
    );
    for (let i = 0; i < 10; i++) {
      await owner.query('update jobs set run_at = now()');
      await minute();
    }
    expect(await rows('select attempts, last_error from jobs')).toEqual([
      { attempts: 8, last_error: 'Razorpay answered 400 Your account does not have enough balance.' },
    ]);
    const emails = await rows(`select body from dev_emails where recipient = 'boss@example.com'`);
    expect(emails).toHaveLength(1);
    expect(emails[0].body).toContain('tried 8 times to send a refund');
  });
});
