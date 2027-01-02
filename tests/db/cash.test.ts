import { afterEach, describe, expect, it } from 'vitest';
import { connect } from '../../scripts/database.ts';
import { makeStaff } from '../../scripts/people.ts';
import type { CashOffer } from '../../src/domain/cash.ts';
import type { OrderView } from '../../src/services/order-page.ts';
import { connectRazorpay, errorOf, ownerUrl, read, send, signIn } from './helpers.ts';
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
  pay,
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
} from './ordering.ts';

startFresh();
afterEach(() => owner.query('delete from settings'));

const fee = 3000;
const hours = (count: number) => count * 60;
const pressCash = async (jar: string, part: object = {}) =>
  press(jar, { method: 'cash', totalPaise: (await totalFor(jar)) + fee, ...part });
/** Orders in cash and answers with the order's number. */
async function order(jar: string, part: object = {}): Promise<string> {
  const answer = await pressCash(jar, part);
  if (!answer.ok) throw new Error(await answer.text());
  return ((await answer.json()) as { number: string }).number;
}
const emails = (number: string) =>
  rows(
    'select recipient, subject, body from dev_emails where body like $1 order by created_at',
    `%${number}%`,
  );
/** What the browser keeps after the link in the email has been opened. */
async function openLink(number: string): Promise<string> {
  const [email] = await emails(number);
  const key = /\/orders\/ZN\d{8}\?key=([0-9a-f]{64})/.exec(email.body)![1];
  return `zuno.order=${number}.${key}`;
}
const act = (number: string, what: 'confirm' | 'online' | 'email', cookie: string) =>
  send(`/orders/${number}/${what}`, {}, { cookie });
const orderIn = async (answer: Response) => ((await answer.json()) as { order: OrderView }).order;
/** Opens the payment window of a cash order. */
async function switchTo(number: string, cookie: string) {
  const { payment } = await orderIn(await act(number, 'online', cookie));
  return { payment: payment! };
}
const waitsFor = async () => (await rows('select check_at from orders'))[0].check_at as Date | null;

describe('an order in cash', () => {
  it('keeps the pieces, adds the charge, empties the cart and sends the link', async () => {
    const jar = await shop([[bottle, 2]]);
    const number = await order(jar);
    const total = 2 * 129900 + 4900 + fee;
    const seen = await view(number, jar);
    expect(seen).toMatchObject({ status: 'awaiting_confirmation', totalPaise: total, payment: null });
    expect(seen.cash).toMatchObject({ feePaise: fee, canConfirm: false, onlinePaise: total - fee });
    expect(seen.cash!.confirmBy - seen.placedAt).toBeGreaterThan(hours(47) * 60_000);
    expect(await stockOf(bottle)).toEqual({ free: 1, reserved: 2 });
    expect((await cartOf(jar)).count).toBe(0);
    // Nothing is asked of Razorpay until the shopper wants to pay online.
    expect(await rows('select from dev_razorpay')).toHaveLength(0);

    const [email, second] = await emails(number);
    expect(second).toBeUndefined();
    expect(email).toMatchObject({
      recipient: 'asha@example.com',
      subject: `Please confirm your order ${number}`,
    });
    expect(email.body).toContain('You chose to pay ₹2,677 in cash on delivery.');
    expect(email.body).toContain('It then costs ₹2,647.');
    expect(email.body).toContain('2 × ');
    expect(email.body).not.toMatch(/\{\w+\}/);
    // Somebody else's email may have been typed, so nothing that was typed is passed on.
    expect(email.body).not.toMatch(/Asha|Indiranagar|98765/);
  });
  it('is one order with one email for a button pressed twice', async () => {
    const jar = await shop();
    const totalPaise = (await totalFor(jar)) + fee;
    const body = { key: newKey(), email: 'asha@example.com', address, method: 'cash', totalPaise };
    const answers = await Promise.all([1, 2, 3].map(() => send('/checkout', body, { cookie: jar })));
    const numbers = await Promise.all(
      answers.map(async (answer) => ((await answer.json()) as { number: string }).number),
    );
    expect(new Set(numbers).size).toBe(1);
    expect(await rows('select from orders')).toHaveLength(1);
    expect((await stockOf(bottle)).reserved).toBe(1);
    await send('/checkout', body, { cookie: jar });
    await minute();
    expect(await rows('select from jobs')).toHaveLength(0);
    expect(await emails(numbers[0]!)).toHaveLength(1);
  });
  it('takes the place of one that was waiting for a payment', async () => {
    const jar = await shop([[bottle, 3]]);
    const { number } = await place(jar);
    await order(jar);
    expect(await story(number)).toEqual(['placed', 'replaced']);
    expect((await stockOf(bottle)).reserved).toBe(3);
  });
  it('is refused when the charge was not shown, and where cash is not possible', async () => {
    const jar = await shop([[bottle, 2]]);
    const code = async (part: object = {}) => {
      const answer = await pressCash(jar, part);
      expect(answer.status).toBe(409);
      return errorOf(answer);
    };
    expect(await code({ totalPaise: await totalFor(jar) })).toBe('cartChanged');
    await owner.query(`insert into settings (name, value) values
      ('cash', '{"isOn":true,"feePaise":3000,"mostPaise":200000,"confirmHours":48}')`);
    expect(await code()).toBe('cashOff');
    await owner.query(`update settings set value = value || '{"mostPaise":1000000,"isOn":false}'`);
    expect(await code()).toBe('cashOff');
    await owner.query('delete from settings');
    await owner.query(`update delivery_zones set cash_allowed = false where name = 'Bengaluru area'`);
    try {
      expect(await code()).toBe('cashOff');
      const { cash } = (await (await read('/cart', jar)).json()) as { cash: CashOffer };
      expect(cash.problem).toBe('area');
    } finally {
      await owner.query('update delivery_zones set cash_allowed = true');
    }
    expect(await rows('select from orders')).toHaveLength(0);
    expect((await stockOf(bottle)).reserved).toBe(0);
  });
  it('is limited for one person and for one address, because it keeps pieces for days', async () => {
    const jar = await shop([[notebooks, 1]]);
    for (let i = 0; i < 3; i++) {
      await shop([[notebooks, 1]], jar);
      await order(jar);
    }
    // Another browser, the same email.
    const other = await shop([[notebooks, 1]]);
    expect(await errorOf(await pressCash(other))).toBe('cashWaiting');
    expect((await press(other)).status).toBe(200);
    const [first] = await rows('select number from orders order by seq limit 1');
    await act(first.number, 'confirm', await openLink(first.number));
    expect((await pressCash(other)).status).toBe(200);

    await owner.query(`update rate_limits set count = 10 where key = 'order-cash:ip:10.0.0.1'`);
    const third = await shop([[notebooks, 1]]);
    expect((await pressCash(third, { email: 'new@example.com' })).status).toBe(429);
  });
  it('still gets its email when sending fails at first', async () => {
    await owner.query('alter table dev_emails rename to emails_away');
    let number: string;
    try {
      number = await order(await shop());
    } finally {
      await owner.query('alter table emails_away rename to dev_emails');
    }
    expect(await emails(number)).toHaveLength(0);
    await owner.query('update jobs set run_at = now()');
    await minute();
    expect(await emails(number)).toHaveLength(1);
  });
});

describe('confirming', () => {
  it('needs the link from the email, not only the browser that ordered', async () => {
    const jar = await shop();
    const number = await order(jar);
    const refused = await act(number, 'confirm', jar);
    expect([refused.status, await errorOf(refused)]).toEqual([403, 'orderLink']);

    const link = await openLink(number);
    expect((await view(number, link)).cash!.canConfirm).toBe(true);
    // Looking is not confirming: mail programs open links by themselves.
    expect((await view(number, jar)).status).toBe('awaiting_confirmation');
    const after = await orderIn(await act(number, 'confirm', link));
    expect(after).toMatchObject({ status: 'confirmed', totalPaise: 129900 + 4900 + fee });
    await act(number, 'confirm', link);
    expect(await story(number)).toEqual(['placed', 'cash_confirmed']);
    expect(await waitsFor()).toBeNull();
    expect((await stockOf(bottle)).reserved).toBe(1);
    // It stays confirmed, however late it gets.
    await age(number, hours(60));
    await minute();
    expect((await view(number, link)).status).toBe('confirmed');
  });
  it('does not work with another key or for another order', async () => {
    const mine = await order(await shop());
    const theirs = await order(await shop([[notebooks, 1]]), { email: 'ravi@example.com' });
    const key = (await openLink(mine)).split('.').pop();
    for (const cookie of [
      `zuno.order=${theirs}.${key}`,
      `zuno.order=${theirs}.${'0'.repeat(64)}`,
      `zuno.order=${theirs}`,
      `zuno.order=${mine}.${key}`,
    ]) {
      expect((await read(`/orders/${theirs}`, cookie)).status).toBe(404);
      expect((await act(theirs, 'confirm', cookie)).status).toBe(404);
    }
    await owner.query(`update orders set created_at = now() - interval '31 days'`);
    expect((await read(`/orders/${mine}`, await openLink(mine))).status).toBe(404);
  });
  it('is asked for once more half way, and never after an answer', async () => {
    const jar = await shop([[notebooks, 1]]);
    const waiting = await order(jar);
    await shop([[notebooks, 1]], jar);
    const answered = await order(jar);
    await act(answered, 'confirm', await openLink(answered));
    for (const number of [waiting, answered]) await age(number, hours(25));
    for (let i = 0; i < 3; i++) await minute();
    expect((await emails(waiting)).map((email) => email.subject)).toEqual([
      `Please confirm your order ${waiting}`,
      `Do you still want your order ${waiting}?`,
    ]);
    expect((await emails(answered)).map((email) => email.subject)).toEqual([
      `Please confirm your order ${answered}`,
      `Your order ${answered} is confirmed`,
    ]);
  });
  it('can be asked for again, but not for ever', async () => {
    const jar = await shop();
    const number = await order(jar);
    for (let i = 0; i < 3; i++) expect((await act(number, 'email', jar)).status).toBe(200);
    expect(await errorOf(await act(number, 'email', jar))).toBe('emailAgain');
    expect(await emails(number)).toHaveLength(4);
    expect((await act(number, 'email', await shop([[notebooks, 1]]))).status).toBe(404);
  });
});

describe('nobody answers', () => {
  it('and after 48 hours the order is cancelled, with its pieces and coupon given back', async () => {
    await owner.query(`insert into coupons (code, kind, value, starts_at)
      values ('SAVE10', 'percent', 10, now() - interval '1 day')`);
    const jar = await shop([[bottle, 3]]);
    await send('/cart/coupon', { code: 'SAVE10' }, { cookie: jar, method: 'PUT' });
    const number = await order(jar);
    expect(await rows('select from coupon_uses')).toHaveLength(1);
    await age(number, hours(47));
    await minute();
    expect((await stockOf(bottle)).free).toBe(0);
    await age(number, hours(1));
    await minute();
    expect(await stockOf(bottle)).toEqual({ free: 3, reserved: 0 });
    expect(await rows('select from coupon_uses')).toHaveLength(0);
    expect(await story(number)).toEqual(['placed', 'not_confirmed']);
    const link = await openLink(number);
    expect(await orderIn(await act(number, 'confirm', link))).toMatchObject({
      status: 'cancelled',
      cash: { canConfirm: false, onlinePaise: null },
    });
    expect((await orderIn(await act(number, 'online', link))).payment).toBeNull();
    // It stays in the list, and the address is forgotten after 90 days.
    await owner.query(`update orders set updated_at = now() - interval '91 days'`);
    await minute(new Date('2027-01-01T21:30:00Z'));
    expect(await rows('select from orders')).toHaveLength(0);
  });
});

describe('paying online after all', () => {
  it('costs less, confirms the order and leaves the cart alone', async () => {
    const jar = await shop();
    const number = await order(jar);
    await shop([[bottle, 1]], jar);
    const link = await openLink(number);
    const opened = await switchTo(number, link);
    expect(opened.payment).toMatchObject({ number, amountPaise: 134800 });
    const { result } = await pay(opened);
    const after = await orderIn(await bring(number, result, link));
    expect(after).toMatchObject({ status: 'confirmed', totalPaise: 134800, cash: null, refund: null });
    expect(await story(number)).toEqual(['placed', 'paid']);
    expect(await waitsFor()).toBeNull();
    // The same thing in the cart now is for another order.
    expect((await cartOf(jar)).count).toBe(1);
    expect((await stockOf(bottle)).reserved).toBe(1);
  });
  it('loses nothing when the window is closed or the bank says no', async () => {
    const jar = await shop();
    const number = await order(jar);
    const first = await switchTo(number, jar);
    await pay(first, { succeeds: false, notify: true });
    expect((await view(number, jar)).status).toBe('awaiting_confirmation');
    // The same payment is opened again, so two tries can never both be paid.
    const second = await switchTo(number, jar);
    expect(second.payment.razorpayOrderId).toBe(first.payment.razorpayOrderId);
    await age(number, 20);
    await minute();
    expect((await stockOf(bottle)).reserved).toBe(1);
    const link = await openLink(number);
    expect((await orderIn(await act(number, 'confirm', link))).status).toBe('confirmed');
  });
  it('is noticed by asking Razorpay when nobody told us', async () => {
    const jar = await shop();
    const number = await order(jar);
    await pay(await switchTo(number, jar));
    await minute();
    expect((await rows('select status from orders'))[0].status).toBe('awaiting_confirmation');
    await age(number, 5);
    await minute();
    expect(await rows('select status, method, total_paise from orders')).toEqual([
      { status: 'confirmed', method: 'online', total_paise: 134800 },
    ]);
  });
  it('counts also after the shopper has confirmed the cash, so nobody pays twice', async () => {
    const jar = await shop();
    const number = await order(jar);
    const opened = await switchTo(number, jar);
    await act(number, 'confirm', await openLink(number));
    await pay(opened);
    await age(number, 5);
    await minute();
    expect(await view(number, jar)).toMatchObject({ status: 'confirmed', totalPaise: 134800, cash: null });
    expect(await story(number)).toEqual(['placed', 'cash_confirmed', 'paid']);
    expect(await waitsFor()).toBeNull();
  });
  it('stops asking once no payment can arrive any more', async () => {
    const jar = await shop();
    const number = await order(jar);
    await switchTo(number, jar);
    await act(number, 'confirm', await openLink(number));
    expect(await waitsFor()).not.toBeNull();
    await age(number, 50);
    await minute();
    expect(await waitsFor()).toBeNull();
  });
  it('after the order was cancelled brings it back, or the money when the pieces are gone', async () => {
    for (const isGone of [false, true]) {
      const jar = await shop();
      const number = await order(jar, { email: `late-${isGone}@example.com` });
      const opened = await switchTo(number, jar);
      await age(number, hours(49));
      await minute();
      // The browser that ordered opens it for one day. The link in the email works for longer.
      const link = await openLink(number);
      expect((await read(`/orders/${number}`, jar)).status).toBe(404);
      expect((await view(number, link)).status).toBe('cancelled');
      if (isGone) await setStock(bottle, 1);
      await pay(opened, { notify: true });
      expect(await view(number, link)).toMatchObject(
        isGone
          ? { status: 'cancelled', refund: { reason: 'sold_out', amountPaise: 134800 } }
          : { status: 'confirmed', cash: null, totalPaise: 134800 },
      );
    }
    expect(await stockOf(bottle)).toEqual({ free: 0, reserved: 1 });
  });
  it('with the wrong amount sends the money back and stays a cash order', async () => {
    const jar = await shop();
    const number = await order(jar);
    const opened = await switchTo(number, jar);
    await owner.query(`update dev_razorpay set content = jsonb_set(content, '{amount}', '100')`);
    await pay(opened, { notify: true });
    expect(await view(number, jar)).toMatchObject({
      status: 'awaiting_confirmation',
      refund: { reason: 'wrong_amount', amountPaise: 100 },
    });
  });
  it('says so when Razorpay does not answer, and the order waits as before', async () => {
    const jar = await shop();
    const number = await order(jar);
    connectRazorpay((path) => (path.endsWith('/v1/orders') ? new Response('', { status: 503 }) : null));
    const answer = await act(number, 'online', jar);
    expect([answer.status, await errorOf(answer)]).toEqual([502, 'paymentOff']);
    expect((await view(number, jar)).status).toBe('awaiting_confirmation');
    expect((await stockOf(bottle)).reserved).toBe(1);
  });
  it('is only for whoever may open the order', async () => {
    const number = await order(await shop());
    const stranger = await shop([[notebooks, 1]]);
    expect((await act(number, 'online', stranger)).status).toBe(404);
    const asha = await signIn(owner, 'asha@example.com');
    expect((await switchTo(number, asha)).payment.amountPaise).toBe(134800);
    expect((await act(number, 'confirm', asha)).status).toBe(403);
  });
});

describe('the rules of the owner', () => {
  it('change what is offered, at once, and only the owner can set them', async () => {
    const { client, db } = await connect(ownerUrl);
    await makeStaff(db, 'boss@example.com', 'owner');
    await makeStaff(db, 'packer@example.com', 'packer');
    await client.end();
    const boss = await signIn(owner, 'boss@example.com');
    const rule = { isOn: true, feePaise: 0, mostPaise: 500_000, confirmHours: 24 };
    const save = (input: object, cookie: string) =>
      send('/admin/delivery/cash', input, { cookie, method: 'PUT' });
    expect((await save(rule, await signIn(owner, 'packer@example.com'))).status).toBe(403);
    const wrong = await save({ ...rule, confirmHours: 0.5 }, boss);
    expect(((await wrong.json()) as { error: { fields: object } }).error.fields).toEqual({
      confirmHours: 'Enter a whole number of hours from 2 to 168.',
    });
    expect((await save(rule, boss)).status).toBe(200);
    const kept = (await (await read('/admin/delivery', boss)).json()) as { cash: object };
    expect(kept.cash).toEqual(rule);

    const jar = await shop();
    const number = await order(jar, { totalPaise: 134800 });
    const { cash, placedAt } = await view(number, jar);
    expect(cash).toMatchObject({ feePaise: 0, onlinePaise: 134800 });
    expect(Math.round((cash!.confirmBy - placedAt) / 3_600_000)).toBe(24);
  });
  it('are kept by the database too', async () => {
    await place(await shop());
    const set = (change: string) => owner.query(`update orders set ${change}`);
    await expect(set(`status = 'awaiting_confirmation'`)).rejects.toThrow('orders_cash');
    await expect(set(`cash_fee_paise = 100, total_paise = total_paise + 100`)).rejects.toThrow('orders_cash');
    await expect(set(`method = 'cash'`)).rejects.toThrow('orders_cash');
  });
});
