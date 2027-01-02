import { describe, expect, it } from 'vitest';
import { send, signIn } from './helpers.ts';
import {
  bottle,
  minute,
  notebooks,
  owner,
  pay,
  place,
  rows,
  shop,
  startFresh,
  stockOf,
  story,
  view,
} from './ordering.ts';
import {
  act,
  askForCash,
  boss,
  buy,
  buyInCash,
  codeOf,
  desk,
  pack,
  packer,
  parcel,
  startStaff,
  support,
} from './staff.ts';

startFresh();
startStaff();

const cancel = (number: string, cookie: string) => send(`/orders/${number}/cancel`, {}, { cookie });
const emails = (words: string) =>
  rows('select recipient, subject, body from dev_emails where subject like $1', `%${words}%`);

describe('the customer cancels', () => {
  it('a paid order: the money goes back, the pieces go on sale, the invoice no longer counts', async () => {
    const { jar, number } = await buy([
      [bottle, 2],
      [notebooks, 1],
    ]);
    const { totalPaise } = await view(number, jar);
    const before = Date.now();
    expect((await cancel(number, jar)).status).toBe(200);
    expect(await stockOf(bottle)).toEqual({ free: 3, reserved: 0 });
    const order = await view(number, jar);
    expect(order).toMatchObject({
      status: 'cancelled',
      cancelledBy: 'customer',
      canCancel: false,
      hasInvoice: false,
      returnable: null,
      refund: { amountPaise: totalPaise, reason: 'cancelled', method: 'online', sentAt: null },
    });
    const days = (order.refund!.dueAt - before) / 86_400_000;
    expect(days).toBeGreaterThan(2);
    expect(days).toBeLessThan(5);
    // The store sends it by itself, and then the email about it.
    await minute();
    await minute();
    expect((await view(number, jar)).refund!.sentAt).toEqual(expect.any(Number));
    expect(await story(number)).toEqual(['placed', 'paid', 'cancelled_by_customer']);

    const [told, ...more] = await emails('is cancelled');
    expect(more).toEqual([]);
    expect(told.recipient).toBe('asha@example.com');
    expect(told.body).toMatch(/^You have cancelled order ZN\d{8}\.\n\nWe send ₹[\d,]+ back to you by \d/);
    expect(told.body).not.toMatch(/\{\w+\}/);
    const [money] = await emails('is on its way back');
    expect(money.body).toContain('You cancelled the order.');
  });

  it('a cash order, before and after it is confirmed', async () => {
    const waiting = await askForCash([[notebooks, 1]]);
    expect((await cancel(waiting.number, waiting.jar)).status).toBe(200);
    const confirmed = await buyInCash([[notebooks, 1]]);
    expect((await cancel(confirmed.number, confirmed.link)).status).toBe(200);
    for (const { number, link } of [waiting, confirmed]) {
      expect(await view(number, link)).toMatchObject({ status: 'cancelled', refund: null });
    }
    expect(await stockOf(notebooks)).toEqual({ free: 20, reserved: 0 });
    const told = await emails('is cancelled');
    expect(told).toHaveLength(2);
    for (const { body } of told) expect(body).toContain('You have paid nothing');
  });

  it('until the parcel leaves, and once', async () => {
    const { jar, number } = await buy();
    await pack(number);
    const answers = await Promise.all([1, 2, 3].map(() => cancel(number, jar)));
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409, 409]);
    expect(await rows('select from refunds')).toHaveLength(1);
    expect(await stockOf(bottle)).toEqual({ free: 3, reserved: 0 });
    expect(await codeOf(await act(number, 'send', packer, parcel))).toBe('orderChanged');

    const gone = await buy();
    await pack(gone.number);
    await act(gone.number, 'send', packer, parcel);
    expect((await view(gone.number, gone.jar)).canCancel).toBe(false);
    expect(await codeOf(await cancel(gone.number, gone.jar))).toBe('cancelTooLate');
    expect((await view(gone.number, gone.jar)).status).toBe('shipped');
  });

  it('only their own order', async () => {
    const { number } = await buy();
    const other = await shop([[notebooks, 1]]);
    expect((await cancel(number, other)).status).toBe(404);
    expect((await send(`/orders/${number}/cancel`, {})).status).toBe(404);
    expect((await desk(number)).status).toBe('confirmed');
  });

  it('and a payment that arrives after that goes back', async () => {
    const { number, link } = await buyInCash();
    const answer = await send(`/orders/${number}/online`, {}, { cookie: link });
    const { order } = (await answer.json()) as { order: { payment: Parameters<typeof pay>[0]['payment'] } };
    await cancel(number, link);
    await pay({ payment: order.payment }, { notify: true });
    await minute();
    expect(await view(number, link)).toMatchObject({
      status: 'cancelled',
      refund: { amountPaise: 134800, reason: 'cancelled', sentAt: expect.any(Number) },
    });
    expect(await stockOf(bottle)).toEqual({ free: 3, reserved: 0 });
  });
});

describe('the store cancels', () => {
  it('only through the owner, who has just signed in', async () => {
    const { jar, number } = await buy();
    for (const cookie of [packer, support, await signIn(owner, 'asha@example.com')]) {
      expect((await act(number, 'cancel', cookie)).status).toBe(403);
    }
    await owner.query(`update sessions set created_at = now() - interval '61 minutes'`);
    const old = await act(number, 'cancel', boss);
    expect(old.status).toBe(401);
    expect(await codeOf(old)).toBe('signInAgain');
    // Everything else still works with the older sign-in.
    expect((await desk(number, boss)).status).toBe('confirmed');

    const fresh = await signIn(owner, 'owner@example.com');
    expect((await act(number, 'cancel', fresh)).status).toBe(200);
    expect(await view(number, jar)).toMatchObject({
      status: 'cancelled',
      cancelledBy: 'store',
      refund: { reason: 'store_cancelled' },
    });
    expect((await desk(number, fresh)).events.at(-1)).toMatchObject({
      reason: 'cancelled_by_store',
      by: 'owner@example.com',
    });
    const [told] = await emails('is cancelled');
    expect(told.body).toContain('We are sorry, we had to cancel order');
    expect(await codeOf(await act(number, 'cancel', fresh))).toBe('orderChanged');
  });

  it('a held order, and the wrong amount that was paid goes back', async () => {
    const jar = await shop();
    const placed = await place(jar);
    await owner.query(
      `update dev_razorpay set content = jsonb_set(content, '{amount}', '5000') where id = $1`,
      [placed.payment.razorpayOrderId],
    );
    await pay(placed, { notify: true });
    expect((await view(placed.number, jar)).status).toBe('held');
    expect(await codeOf(await cancel(placed.number, jar))).toBe('cancelTooLate');
    expect((await act(placed.number, 'cancel', boss)).status).toBe(200);
    await minute();
    expect(await view(placed.number, jar)).toMatchObject({
      status: 'cancelled',
      refund: { amountPaise: 5000, sentAt: expect.any(Number) },
    });
    expect(await stockOf(bottle)).toEqual({ free: 3, reserved: 0 });
  });
});
