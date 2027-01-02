import { afterEach, describe, expect, it } from 'vitest';
import { connect } from '../../scripts/database.ts';
import { makeStaff } from '../../scripts/people.ts';
import type { InvoiceContent } from '../../src/domain/invoice.ts';
import { open, ownerUrl, read, send, signIn, storeUrl } from './helpers.ts';
import {
  address,
  age,
  bottle,
  bring,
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
  totalFor,
  view,
} from './ordering.ts';

startFresh();
afterEach(() => owner.query('update sellers set legal_name = null, address = null'));

type Row = { number: string; content: InvoiceContent; cancelled_at: Date | null };
const invoices = (order: string): Promise<Row[]> =>
  rows(
    `select i.number, i.content, i.cancelled_at from invoices i join orders o on o.id = i.order_id
     where o.number = $1 order by i.number`,
    order,
  );
const emails = (order: string) =>
  rows(
    'select recipient, subject, body from dev_emails where body like $1 order by created_at',
    `%${order}%`,
  );
const confirmations = async (order: string) =>
  (await emails(order)).filter((email) => !/confirm your order/.test(email.subject));

/** Orders and pays online, as a shopper does. */
async function buy(items?: Parameters<typeof shop>[0], part: object = {}) {
  const jar = await shop(items);
  const placed = await place(jar, part);
  const { result } = await pay(placed);
  await bring(placed.number, result, jar);
  return { jar, number: placed.number };
}
/** Orders in cash. Answers with the cookie of the link in the email too. */
async function buyInCash() {
  const jar = await shop();
  const answer = await press(jar, { method: 'cash', totalPaise: (await totalFor(jar)) + 3000 });
  const { number } = (await answer.json()) as { number: string };
  const key = /\?key=(\w+)/.exec((await emails(number))[0].body)![1];
  return { jar, number, link: `zuno.order=${number}.${key}` };
}
const act = (number: string, what: string, cookie: string) =>
  send(`/orders/${number}/${what}`, {}, { cookie });

describe('a paid order', () => {
  it('gets one invoice and one email, at once', async () => {
    const { jar, number } = await buy([
      [bottle, 2],
      [notebooks, 1],
    ]);
    const [invoice, second] = await invoices(number);
    expect(second).toBeUndefined();
    expect(invoice!.number).toMatch(/^ZN\/\d\d-\d\d\/000001$/);
    expect(invoice!.content).toMatchObject({
      seller: { name: 'ZUNO', legalName: null, address: null },
      order: { number },
      buyer: { email: 'asha@example.com', address: { name: 'Asha Rao', pincode: '560038' } },
      deliveryPaise: 4900,
      cashFeePaise: 0,
      method: 'online',
    });
    const { lines, itemsPaise, totalPaise } = invoice!.content;
    expect(lines.map((line) => [line.sku, line.quantity])).toEqual([
      [bottle, 2],
      [notebooks, 1],
    ]);
    expect(lines.reduce((sum, line) => sum + line.pricePaise * line.quantity, 0)).toBe(itemsPaise);
    expect(totalPaise).toBe(itemsPaise + 4900);
    expect((await view(number, jar)).hasInvoice).toBe(true);

    await minute();
    const [email, another] = await emails(number);
    expect(another).toBeUndefined();
    expect(email).toMatchObject({
      recipient: 'asha@example.com',
      subject: `Your order ${number} is confirmed`,
    });
    expect(email.body).toContain('Delivery: ₹49\nTotal: ₹');
    expect(email.body).toContain('online.\nIt arrives in 2 to 3 days at pincode 560038.');
    expect(email.body).toContain(`invoice ${invoice!.number}:\nhttp`);
    expect(email.body).not.toMatch(/\{\w+\}|Coupon|Cash/);
    // Somebody else's email may have been typed, so nothing that was typed is passed on.
    expect(email.body).not.toMatch(/Asha|Indiranagar|98765/);
    // The link opens the order in a browser that knows nothing about it.
    const key = /\/orders\/ZN\d{8}\?key=([0-9a-f]{64})/.exec(email.body)![1];
    expect((await view(number, `zuno.order=${number}.${key}`)).status).toBe('confirmed');
  });
  it('has none before the money is there', async () => {
    const jar = await shop();
    const placed = await place(jar);
    await pay(placed, { succeeds: false, notify: true });
    expect(await invoices(placed.number)).toHaveLength(0);
    expect((await view(placed.number, jar)).hasInvoice).toBe(false);
    expect(await emails(placed.number)).toHaveLength(0);
  });
  it('gets them also when only the notification or the timed job hears of the payment', async () => {
    const jar = await shop([[notebooks, 1]]);
    const told = await place(jar);
    await pay(told, { notify: true });
    const silent = await place(await shop([[notebooks, 1]]));
    await pay(silent);
    await age(silent.number, 6);
    await minute();
    for (const { number } of [told, silent]) {
      expect(await invoices(number)).toHaveLength(1);
      expect(await confirmations(number)).toHaveLength(1);
    }
  });
  it('gets them when it is paid late, and none when the money goes back', async () => {
    for (const isGone of [false, true]) {
      const placed = await place(await shop([[bottle, 1]]));
      await age(placed.number, 20);
      await minute();
      if (isGone) await setStock(bottle, 1);
      await pay(placed, { notify: true });
      await minute();
      expect(await invoices(placed.number)).toHaveLength(isGone ? 0 : 1);
      const subjects = (await confirmations(placed.number)).map((email) => email.subject);
      expect(subjects.includes(`Your order ${placed.number} is confirmed`)).toBe(!isGone);
    }
  });
  it('shows a coupon, also one that pays for part of it', async () => {
    await owner.query(`insert into coupons (code, kind, value, starts_at)
      values ('SAVE10', 'percent', 10, now() - interval '1 day')`);
    const jar = await shop([[bottle, 2]]);
    await send('/cart/coupon', { code: 'SAVE10' }, { cookie: jar, method: 'PUT' });
    const placed = await place(jar);
    const { result } = await pay(placed);
    await bring(placed.number, result, jar);
    const [{ content }] = (await invoices(placed.number)) as [Row];
    expect(content).toMatchObject({ couponCode: 'SAVE10', discountPaise: 25980, totalPaise: 238720 });
    expect(content.lines[0]!.discountPaise).toBe(25980);
    const [email] = await emails(placed.number);
    expect(email.body).toContain(': ₹2,598\nCoupon SAVE10: −₹259.80\nDelivery: ₹49\nTotal: ₹2,387.20');
  });
});

describe('a cash order', () => {
  it('gets its invoice and the email once it is confirmed', async () => {
    const { number, link } = await buyInCash();
    expect(await invoices(number)).toHaveLength(0);
    await act(number, 'confirm', link);
    await act(number, 'confirm', link);
    const [invoice, second] = await invoices(number);
    expect(second).toBeUndefined();
    expect(invoice!.content).toMatchObject({ method: 'cash', cashFeePaise: 3000, totalPaise: 137800 });
    const [email, another] = await confirmations(number);
    expect(another).toBeUndefined();
    expect(email.body).toContain('Please have ₹1,378 ready in cash.');
    expect(email.body).toContain('Cash on delivery: ₹30\nTotal: ₹1,378');
  });
  it('gets another invoice when it is paid online later, and the first is cancelled', async () => {
    const { number, link } = await buyInCash();
    await act(number, 'confirm', link);
    const answer = (await (await act(number, 'online', link)).json()) as {
      order: { payment: Parameters<typeof pay>[0]['payment'] };
    };
    const { result } = await pay({ payment: answer.order.payment });
    await bring(number, result, link);
    const [first, second, third] = await invoices(number);
    expect(third).toBeUndefined();
    expect(first!.cancelled_at).not.toBeNull();
    expect(second).toMatchObject({
      cancelled_at: null,
      content: { method: 'online', cashFeePaise: 0, totalPaise: 134800 },
    });
    // The first says what it said before.
    expect(first!.content.totalPaise).toBe(137800);
    const [, paid, another] = await confirmations(number);
    expect(another).toBeUndefined();
    expect(paid.subject).toBe(`We have received your payment for order ${number}`);
    expect(paid.body).toContain('We have received ₹1,348');
    expect(paid.body).toContain(second!.number);
    expect(paid.body).not.toMatch(/ready in cash/);
  });
  it('has one invoice when it was paid online before anyone confirmed it', async () => {
    const { number, jar } = await buyInCash();
    const answer = (await (await act(number, 'online', jar)).json()) as {
      order: { payment: Parameters<typeof pay>[0]['payment'] };
    };
    const { result } = await pay({ payment: answer.order.payment });
    await bring(number, result, jar);
    expect(await invoices(number)).toHaveLength(1);
    expect((await confirmations(number)).map((email) => email.subject)).toEqual([
      `Your order ${number} is confirmed`,
    ]);
  });
});

describe('invoices', () => {
  it('have numbers without gaps, also for orders that are paid at the same moment', async () => {
    const placed = await Promise.all(
      [1, 2, 3, 4, 5, 6].map(async (index) =>
        place(await shop([[notebooks, 1]]), { email: `buyer${index}@example.com` }),
      ),
    );
    await Promise.all(placed.map((order) => pay(order, { notify: true })));
    await minute();
    const numbers = (await rows('select number from invoices order by number')).map((row) =>
      Number(row.number.split('/')[2]),
    );
    expect(numbers).toEqual([1, 2, 3, 4, 5, 6]);
  });
  it('keep what they said when the business, the product or the address changes', async () => {
    const { client, db } = await connect(ownerUrl);
    await makeStaff(db, 'boss@example.com', 'owner');
    await makeStaff(db, 'packer@example.com', 'packer');
    await client.end();
    const boss = await signIn(owner, 'boss@example.com');
    const save = (business: object, cookie: string) =>
      send('/admin/business', business, { cookie, method: 'PUT' });
    const business = { legalName: 'Asha Stores', address: '5 MG Road\nBengaluru, Karnataka 560001' };
    const packer = await signIn(owner, 'packer@example.com');
    expect((await save(business, packer)).status).toBe(403);
    expect((await read('/admin/business', packer)).status).toBe(403);
    expect((await save({ ...business, address: ' ' }, boss)).status).toBe(400);
    expect((await save(business, boss)).status).toBe(200);
    expect(await (await read('/admin/business', boss)).json()).toEqual({ business });

    const { number } = await buy();
    const [before] = await invoices(number);
    expect(before!.content.seller).toEqual({ name: 'ZUNO', ...business });
    await save({ legalName: 'Another name', address: 'Elsewhere' }, boss);
    await owner.query(`update order_items set name = 'Something else'`);
    expect((await invoices(number))[0]).toEqual(before);
  });
  it('cannot be changed or deleted by the store', async () => {
    await buy();
    const store = await open(storeUrl);
    try {
      await expect(store.query(`update invoices set content = '{}'`)).rejects.toThrow('permission denied');
      await expect(store.query('delete from invoices')).rejects.toThrow('permission denied');
    } finally {
      await store.end();
    }
  });
  it('are not lost when an order is cleaned up after 90 days', async () => {
    const { number } = await buy(undefined, { address });
    await owner.query(`delete from payments`);
    await owner.query(`update orders set status = 'cancelled', updated_at = now() - interval '91 days'`);
    await minute(new Date('2027-01-01T21:30:00Z'));
    expect(await invoices(number)).toHaveLength(1);
  });
  it('are not used up when the change around them fails', async () => {
    const placed = await place(await shop());
    await owner.query('alter table jobs rename to jobs_away');
    try {
      const { result } = await pay(placed);
      expect(result).toBeDefined();
      await age(placed.number, 6);
      await minute();
    } finally {
      await owner.query('alter table jobs_away rename to jobs');
    }
    expect(await rows('select from invoices')).toHaveLength(0);
    await age(placed.number, 6);
    await minute();
    expect((await invoices(placed.number)).map((invoice) => invoice.number.slice(-6))).toEqual(['000001']);
  });
});
