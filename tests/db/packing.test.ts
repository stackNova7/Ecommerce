import { beforeEach, describe, expect, it } from 'vitest';
import { connect } from '../../scripts/database.ts';
import { makeStaff } from '../../scripts/people.ts';
import type { StaffOrderRow } from '../../src/db/queries/packing.ts';
import type { StaffOrder } from '../../src/services/order-desk.ts';
import { ownerUrl, read, send, signIn } from './helpers.ts';
import {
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
  shop,
  startFresh,
  stockOf,
  story,
  totalFor,
  view,
} from './ordering.ts';

startFresh();

let boss: string;
let packer: string;
let support: string;
beforeEach(async () => {
  const { client, db } = await connect(ownerUrl);
  for (const role of ['owner', 'packer', 'support'] as const)
    await makeStaff(db, `${role}@example.com`, role);
  await client.end();
  boss = await signIn(owner, 'owner@example.com');
  packer = await signIn(owner, 'packer@example.com');
  support = await signIn(owner, 'support@example.com');
});

/** The smallest thing that starts like a JPEG. */
const picture = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const at = (number: string, what: string) => `/admin/orders/${number}/${what}`;
const act = (number: string, what: string, cookie = packer, body: object = {}) =>
  send(at(number, what), body, { cookie });
const desk = async (number: string, cookie = packer) =>
  ((await (await read(`/admin/orders/${number}`, cookie)).json()) as { order: StaffOrder }).order;

async function upload(cookie = packer) {
  const answer = await send('/admin/orders/photos/laptop', null, { cookie, content: picture });
  return ((await answer.json()) as { source: string }).source;
}
const photograph = async (number: string, kind: 'open' | 'sealed', cookie = packer) =>
  act(number, 'photos', cookie, { kind, source: await upload() });

async function buy(items?: Parameters<typeof shop>[0]) {
  const jar = await shop(items);
  const placed = await place(jar);
  const { result } = await pay(placed);
  await bring(placed.number, result, jar);
  return { jar, number: placed.number };
}
async function buyInCash() {
  const jar = await shop();
  const answer = await press(jar, { method: 'cash', totalPaise: (await totalFor(jar)) + 3000 });
  const { number } = (await answer.json()) as { number: string };
  const [email] = await rows('select body from dev_emails where body like $1', `%${number}%`);
  const link = `zuno.order=${number}.${/\?key=(\w+)/.exec(email.body)![1]}`;
  await send(`/orders/${number}/confirm`, {}, { cookie: link });
  return { jar, number, link };
}
async function pack(number: string) {
  await photograph(number, 'open');
  await photograph(number, 'sealed');
  return act(number, 'pack');
}
const parcel = { courier: 'India Post', trackingNumber: 'EX123456789IN', trackingUrl: null };
const codeOf = async (answer: Response) =>
  ((await answer.json()) as { error?: { code: string } }).error?.code ?? null;

describe('packing and sending', () => {
  it('takes an order from paid to delivered, with stock, story and email', async () => {
    const { jar, number } = await buy([
      [bottle, 2],
      [notebooks, 1],
    ]);
    expect(await stockOf(bottle)).toEqual({ free: 1, reserved: 2 });
    expect((await pack(number)).status).toBe(200);
    // Nothing leaves the stock before the parcel leaves the house.
    expect(await stockOf(bottle)).toEqual({ free: 1, reserved: 2 });
    expect((await act(number, 'send', packer, parcel)).status).toBe(200);
    expect(await stockOf(bottle)).toEqual({ free: 1, reserved: 0 });
    expect(
      await rows(
        `select v.sku, m.change, m.reason, u.email from stock_movements m
        join variants v on v.id = m.variant_id join orders o on o.id = m.order_id join users u on u.id = m.user_id
        where o.number = $1 order by v.sku`,
        number,
      ),
    ).toEqual([
      { sku: bottle, change: -2, reason: 'sold', email: 'packer@example.com' },
      { sku: notebooks, change: -1, reason: 'sold', email: 'packer@example.com' },
    ]);
    expect((await act(number, 'delivered', boss)).status).toBe(200);
    expect(await story(number)).toEqual(['placed', 'paid', 'packed', 'shipped', 'delivered']);

    const order = await view(number, jar);
    expect(order).toMatchObject({ status: 'delivered', shipment: { ...parcel } });
    expect(order.shipment!.deliveredAt).toBeGreaterThanOrEqual(order.shipment!.sentAt);
    expect(Object.keys(order.reached).sort()).toEqual([
      'awaiting_payment',
      'confirmed',
      'delivered',
      'packed',
      'shipped',
    ]);
    expect((await desk(number, boss)).events.map(({ reason, by }) => [reason, by])).toEqual([
      ['placed', null],
      ['paid', null],
      ['packed', 'packer@example.com'],
      ['shipped', 'packer@example.com'],
      ['delivered', 'owner@example.com'],
    ]);

    await minute();
    const sent = await rows(`select recipient, body from dev_emails where subject like '%on its way%'`);
    expect(sent).toHaveLength(1);
    expect(sent[0].recipient).toBe('asha@example.com');
    expect(sent[0].body).toContain('Courier: India Post\nTracking number: EX123456789IN\n\nSee your order');
    expect(sent[0].body).not.toMatch(/\{\w+\}|cash|Asha|Indiranagar/);
  });

  it('needs a photo of each kind, and keeps one of each once it is packed', async () => {
    const { number } = await buy();
    expect(await codeOf(await act(number, 'pack'))).toBe('noPackingPhotos');
    await photograph(number, 'open');
    await photograph(number, 'open');
    expect(await codeOf(await act(number, 'pack'))).toBe('noPackingPhotos');
    await photograph(number, 'sealed');
    expect((await act(number, 'pack')).status).toBe(200);
    const { photos } = await desk(number);
    expect(photos.map((photo) => photo.kind)).toEqual(['open', 'open', 'sealed']);
    const drop = (id: string) => send(at(number, `photos/${id}`), {}, { cookie: packer, method: 'DELETE' });
    expect(await codeOf(await drop(photos[2]!.id))).toBe('lastPackingPhoto');
    expect((await drop(photos[0]!.id)).status).toBe(200);
    expect(await codeOf(await drop(photos[1]!.id))).toBe('lastPackingPhoto');
    expect((await desk(number)).photos).toHaveLength(2);
    for (let count = 2; count < 6; count++) await photograph(number, 'sealed');
    expect(await codeOf(await photograph(number, 'sealed'))).toBe('packingPhotos');
    await act(number, 'send', packer, parcel);
    expect(await codeOf(await drop(photos[1]!.id))).toBe('orderChanged');
  });

  it('happens once and in order, also when two people press together', async () => {
    const { number } = await buy();
    expect(await codeOf(await act(number, 'send', packer, parcel))).toBe('orderChanged');
    expect(await codeOf(await act(number, 'delivered', boss))).toBe('orderChanged');
    await pack(number);
    const answers = await Promise.all([1, 2, 3].map(() => act(number, 'send', boss, parcel)));
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409, 409]);
    expect(await stockOf(bottle)).toEqual({ free: 2, reserved: 0 });
    const moved = `select from stock_movements m join orders o on o.id = m.order_id where o.number = $1`;
    expect(await rows(moved, number)).toHaveLength(1);
  });

  it('is only for orders that are confirmed', async () => {
    const { number } = await place(await shop());
    expect(await codeOf(await photograph(number, 'open', boss))).toBe('orderChanged');
    expect(await codeOf(await act(number, 'pack', boss))).toBe('orderChanged');
    expect(await codeOf(await act('ZN99999999', 'pack', boss))).toBe('notFound');
  });

  it('checks what is typed about the parcel, and lets a wrong number be corrected', async () => {
    const { jar, number } = await buy();
    await pack(number);
    for (const [wrong, field] of [
      [{ ...parcel, courier: ' ' }, 'courier'],
      [{ ...parcel, trackingNumber: 'a b' }, 'trackingNumber'],
      [{ ...parcel, trackingUrl: 'javascript:alert(1)' }, 'trackingUrl'],
      [{ ...parcel, trackingUrl: 'http://example.com' }, 'trackingUrl'],
    ] as const) {
      const answer = await act(number, 'send', packer, wrong);
      expect(answer.status).toBe(400);
      expect(await answer.json()).toMatchObject({ error: { fields: { [field]: expect.any(String) } } });
    }
    // In person: no number and no page to follow.
    await act(number, 'send', packer, {
      courier: 'We bring it ourselves',
      trackingNumber: '',
      trackingUrl: '',
    });
    expect((await view(number, jar)).shipment).toMatchObject({ trackingNumber: null, trackingUrl: null });
    const change = (cookie: string) => send(at(number, 'shipment'), parcel, { cookie, method: 'PUT' });
    expect((await change(packer)).status).toBe(200);
    expect((await view(number, jar)).shipment).toMatchObject(parcel);
    await act(number, 'delivered', boss);
    expect(await codeOf(await change(packer))).toBe('orderChanged');
    expect((await desk(number, boss)).couriers).toEqual(['India Post']);
  });
});

describe('a cash order', () => {
  it('tells the courier what to collect, and the customer what to have ready', async () => {
    const { number, link } = await buyInCash();
    await pack(number);
    expect((await desk(number)).collectPaise).toBe(137800);
    expect((await view(number, link)).cash).toMatchObject({ onlinePaise: null });
    await act(number, 'send', packer, parcel);
    const [email] = await rows(`select body from dev_emails where subject like '%on its way%'`);
    expect(email.body).toContain('Please have ₹1,378 ready in cash.');
  });
  it('is not packed while it is being paid for online', async () => {
    const { number, link } = await buyInCash();
    const answer = await send(`/orders/${number}/online`, {}, { cookie: link });
    const { order } = (await answer.json()) as { order: { payment: Parameters<typeof pay>[0]['payment'] } };
    await photograph(number, 'open');
    await photograph(number, 'sealed');
    expect(await codeOf(await act(number, 'pack'))).toBe('beingPaid');
    // The window has closed, so it is packed for cash. A bank that answers even later is too late.
    await age(number, 16);
    expect((await act(number, 'pack')).status).toBe(200);
    await pay({ payment: order.payment }, { notify: true });
    await minute();
    await minute();
    expect(await view(number, link)).toMatchObject({
      status: 'packed',
      totalPaise: 137800,
      refund: { amountPaise: 134800, reason: 'already_packed', sentAt: expect.any(Number) },
    });
    expect((await desk(number)).collectPaise).toBe(137800);
  });
  it('finds such a late payment by itself when no notification comes', async () => {
    const { number, link } = await buyInCash();
    const answer = await send(`/orders/${number}/online`, {}, { cookie: link });
    const { order } = (await answer.json()) as { order: { payment: Parameters<typeof pay>[0]['payment'] } };
    await age(number, 16);
    await pack(number);
    await pay({ payment: order.payment });
    await minute();
    expect((await view(number, link)).refund).toMatchObject({ reason: 'already_packed' });
  });
});

describe('who sees what', () => {
  const list = async (cookie: string, query = '') =>
    (await (await read(`/admin/orders${query}`, cookie)).json()) as {
      rows: StaffOrderRow[];
      isMore: boolean;
      counts: { group: string; count: number }[];
    };

  it('lists orders by what has to be done, oldest first', async () => {
    const first = await buy([[notebooks, 1]]);
    const second = await buy([[notebooks, 2]]);
    const unpaid = await place(await shop([[notebooks, 1]]));
    await pack(second.number);
    const third = await buy([[notebooks, 1]]);
    const queue = await list(packer);
    expect(queue.rows.map((row) => row.number)).toEqual([first.number, third.number]);
    expect(queue.rows[0]).toMatchObject({ name: 'Asha Rao', city: 'Bengaluru', count: 1, method: 'online' });
    expect(queue.rows[0]!.dueAt! - queue.rows[0]!.placedAt).toBeGreaterThan(3 * 86_400_000 - 1);
    expect(queue.counts).toEqual([
      { group: 'to_pack', count: 2 },
      { group: 'packed', count: 1 },
      { group: 'sent', count: 0 },
    ]);
    expect((await list(boss, '?group=waiting')).rows.map((row) => row.number)).toEqual([unpaid.number]);
    expect((await list(boss)).counts).toHaveLength(7);
    expect((await list(boss, '?group=to_pack&skip=1')).rows).toHaveLength(1);
  });

  it('finds an order by number for everyone, and by person for the owner and support', async () => {
    const { number } = await buy();
    const find = async (cookie: string, words: string) =>
      (await list(cookie, `?group=all&words=${encodeURIComponent(words)}`)).rows.length;
    for (const words of [number, number.slice(4), 'asha', 'ASHA@example', '98765']) {
      expect(await find(support, words)).toBe(1);
    }
    expect(await find(packer, number)).toBe(1);
    expect(await find(packer, 'asha')).toBe(0);
    for (const words of ['%', '_', '\\', "'", 'nobody']) expect(await find(boss, words)).toBe(0);
  });

  it('keeps packers to what they pack, and support to looking', async () => {
    const { number } = await buy();
    expect((await desk(number)).email).toBeNull();
    expect((await desk(number, support)).email).toBe('asha@example.com');
    const waiting = await place(await shop([[notebooks, 1]]));
    expect((await read(`/admin/orders/${waiting.number}`, packer)).status).toBe(404);
    expect((await read(`/admin/orders/${waiting.number}`, support)).status).toBe(200);
    expect((await read('/admin/orders?group=closed', packer)).status).toBe(403);

    expect((await photograph(number, 'open', support)).status).toBe(403);
    await photograph(number, 'open');
    await photograph(number, 'sealed');
    for (const what of ['pack', 'send', 'delivered'])
      expect((await act(number, what, support, parcel)).status).toBe(403);
    expect((await send('/admin/orders/photos', {}, { cookie: support })).status).toBe(403);
    await act(number, 'pack');
    await act(number, 'send', packer, parcel);
    expect((await act(number, 'delivered', packer)).status).toBe(403);
    expect((await desk(number)).status).toBe('shipped');
    const shopper = await signIn(owner, 'asha@example.com');
    for (const path of ['/admin/orders', `/admin/orders/${number}`])
      expect((await read(path, shopper)).status).toBe(403);
  });

  it('opens packing photos for staff and for the customer, and for nobody else', async () => {
    const { jar, number } = await buy();
    await photograph(number, 'open');
    await photograph(number, 'sealed');
    const [photo] = (await desk(number)).photos;
    const mine = `/orders/${number}/photos/${photo!.id}`;
    expect((await read(`/admin${mine}`, support)).status).toBe(200);
    // Until the box is closed the packer may still take another one.
    expect((await read(mine, jar)).status).toBe(404);
    expect((await view(number, jar)).photos).toEqual([]);
    await act(number, 'pack');
    const shown = (await view(number, jar)).photos;
    expect(shown.map(({ kind }) => kind)).toEqual(['open', 'sealed']);
    expect(shown[0]!.url).toBe(`/api${mine}`);
    const answer = await read(mine, jar);
    expect(answer.headers.get('content-type')).toBe('image/jpeg');
    expect(answer.headers.get('cache-control')).toContain('private');
    expect(new Uint8Array(await answer.arrayBuffer())).toEqual(picture);

    const other = await buy([[notebooks, 1]]);
    await pack(other.number);
    const strange = await signIn(owner, 'ravi@example.com');
    expect((await read(mine)).status).toBe(404);
    expect((await read(mine, strange)).status).toBe(404);
    expect((await read(`/orders/${other.number}/photos/${photo!.id}`, other.jar)).status).toBe(404);
    const [{ source }] = await rows('select source from packing_photos where id = $1', photo!.id);
    expect((await read(`/photos/${source.split('/').at(-1)}`, boss)).status).toBe(404);
  });

  it('takes only photos that the store has given a name', async () => {
    const { number } = await buy();
    for (const source of ['/api/photos/x', 'https://example.com/a.jpg', 'zuno/packing/../other'])
      expect((await act(number, 'photos', packer, { kind: 'open', source })).status).toBe(400);
  });
});
