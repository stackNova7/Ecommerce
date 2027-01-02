import { describe, expect, it } from 'vitest';
import { open, read, send, signIn, storeUrl } from './helpers.ts';
import {
  bottle,
  bring,
  minute,
  notebooks,
  owner,
  pay,
  place,
  rows,
  shop,
  startFresh,
  stockOf,
  view,
} from './ordering.ts';
import {
  ask,
  bought,
  broken,
  check,
  emails,
  lists,
  newest,
  sendBack,
  sendMoney,
  step,
  type Conditions,
  type Items,
} from './sending-back.ts';
import {
  boss,
  buy,
  buyInCash,
  codeOf,
  deliver,
  desk,
  pack,
  packer,
  picture,
  startStaff,
  support,
} from './staff.ts';

startFresh();
startStaff();

describe('a return from request to refund', () => {
  it('when something arrived broken', async () => {
    const { jar, number } = await bought([
      [bottle, 2],
      [notebooks, 1],
    ]);
    const before = await view(number, jar);
    expect(before.returnable!.items).toEqual([
      { sku: bottle, left: 2, onlyFaults: false },
      { sku: notebooks, left: 1, onlyFaults: false },
    ]);
    expect((await ask(number, jar, [[bottle, 1]], broken)).status).toBe(200);
    const { id } = await newest(number, jar);
    expect(await view(number, jar)).toMatchObject({
      returnable: { items: [{ sku: bottle, left: 1 }, { sku: notebooks }] },
      returns: [{ status: 'requested', reason: 'damaged', items: [{ sku: bottle, quantity: 1 }] }],
    });
    await minute();
    expect((await emails('wants to send back'))[0]).toContain('It arrived damaged or does not work');

    expect((await step(id, 'approve', { answer: 'Please keep the box.' })).status).toBe(200);
    expect((await emails('You can send it back'))[0]).toContain('Please keep the box.');
    const pickup = { courier: 'India Post', trackingNumber: 'EX1IN' };
    expect((await step(id, 'pickup', pickup)).status).toBe(200);
    expect((await emails('on its way to us'))[0]).toMatch(/India Post has collected[^]+EX1IN/);
    expect((await step(id, 'arrived')).status).toBe(200);
    const free = await stockOf(bottle);
    const started = Date.now();
    expect((await check(id, [[bottle, 'damaged']])).status).toBe(200);

    // A broken piece is written off: it came back and it left again.
    expect(await stockOf(bottle)).toEqual(free);
    expect(
      await rows(`select m.reason, m.change, u.email from stock_movements m join users u on u.id = m.user_id
        where m.reason in ('returned', 'damaged') order by m.change desc`),
    ).toEqual([
      { reason: 'returned', change: 1, email: 'support@example.com' },
      { reason: 'damaged', change: -1, email: 'support@example.com' },
    ]);

    const price = before.lines.find((line) => line.sku === bottle)!.pricePaise;
    const amountPaise = price + before.deliveryPaise;
    expect(before.deliveryPaise).toBeGreaterThan(0);
    const checked = await newest(number, jar);
    expect(checked).toMatchObject({
      status: 'refund_due',
      extrasPaise: before.deliveryPaise,
      refund: { amountPaise, method: 'online', sentAt: null },
    });
    expect(checked.refund!.dueAt - started).toBeGreaterThan(2 * 86_400_000 - 60_000);
    // Support may not send money, and it does not leave by itself.
    await minute();
    expect((await newest(number, jar)).refund!.sentAt).toBeNull();
    const [owed] = (await lists()).waiting;
    expect(owed).toMatchObject({ number, amountPaise, reason: 'returned', returnId: id, isTrying: false });
    expect((await sendMoney(owed!.id)).status).toBe(200);
    expect(await lists()).toMatchObject({ waiting: [], sent: [{ number, amountPaise }] });
    const done = await newest(number, jar);
    expect(done).toMatchObject({ status: 'refunded', refund: { sentAt: expect.any(Number) } });
    expect(Object.keys(done.reached).sort()).toEqual(
      ['approved', 'checking', 'picked_up', 'refund_due', 'refunded', 'requested'].sort(),
    );
    await minute();
    expect((await emails('is on its way back'))[0]).toContain('It is for what you sent back.');
    for (const body of await emails('')) expect(body).not.toMatch(/\{\w+\}/);

    expect(done.creditNote).toMatch(/^ZC\/\d\d-\d\d\/000001$/);
    const [{ content }] = await rows('select content from credit_notes');
    expect(content).toMatchObject({
      order: { number },
      lines: [{ sku: bottle, quantity: 1, paidPaise: price }],
      extrasPaise: before.deliveryPaise,
      totalPaise: amountPaise,
    });
    expect(content.invoice.number).toMatch(/^ZN\//);
  });

  it('when someone changed their mind: a good piece is sold again, and delivery is not paid back', async () => {
    const { jar, number } = await bought([[bottle, 2]]);
    expect(await stockOf(bottle)).toEqual({ free: 1, reserved: 0 });
    const one = await sendBack(number, jar, [[bottle, 2]], [[bottle, 'good']]);
    expect(await stockOf(bottle)).toEqual({ free: 3, reserved: 0 });
    const { itemsPaise } = await view(number, jar);
    expect(one).toMatchObject({ extrasPaise: 0, refund: { amountPaise: itemsPaise } });
  });

  it('pays delivery back once, and never more than was paid', async () => {
    await owner.query(
      `insert into coupons (code, kind, value, starts_at) values ('ODD7', 'percent', 7, now())`,
    );
    const jar = await shop([
      [bottle, 1],
      [notebooks, 3],
    ]);
    await send('/cart/coupon', { code: 'ODD7' }, { cookie: jar, method: 'PUT' });
    const placed = await place(jar);
    const { number } = placed;
    await bring(number, (await pay(placed)).result, jar);
    await deliver(number);
    const { totalPaise, discountPaise } = await view(number, jar);
    expect(discountPaise).toBeGreaterThan(0);
    let back = 0;
    for (let round = 0; round < 3; round++) {
      const one = await sendBack(number, jar, [[notebooks, 1]], [[notebooks, 'damaged']], broken);
      expect(one.extrasPaise > 0).toBe(round === 0);
      back += one.refund!.amountPaise;
    }
    back += (await sendBack(number, jar, [[bottle, 1]], [[bottle, 'good']])).refund!.amountPaise;
    expect(back).toBe(totalPaise);
    for (const { id } of (await lists()).waiting) expect((await sendMoney(id)).status).toBe(200);
    expect((await lists()).waiting).toEqual([]);
    expect((await view(number, jar)).returnable).toBeNull();
  });

  it('for cash goes into the list, to be paid by UPI', async () => {
    const { number, link } = await buyInCash();
    await deliver(number);
    const one = await sendBack(number, link, [[bottle, 1]], [[bottle, 'damaged']], broken);
    // Everything at the door comes back, with the charge for cash.
    expect(one.refund).toMatchObject({ method: 'upi', amountPaise: 137800 });
    const [owed] = (await lists()).waiting;
    expect(await codeOf(await sendMoney(owed!.id))).toBe('refundChanged');
    expect((await newest(number, link)).status).toBe('refund_due');
  });
});

describe('a return that is not accepted', () => {
  it('has a reason, and can be asked for again', async () => {
    const { jar, number } = await bought();
    await ask(number, jar, [[bottle, 1]]);
    const { id } = await newest(number, jar);
    const silent = await step(id, 'reject', { answer: ' ' });
    expect(await silent.json()).toMatchObject({ error: { fields: { answer: expect.any(String) } } });
    expect((await step(id, 'reject', { answer: 'The seal is broken.' })).status).toBe(200);
    expect(await newest(number, jar)).toMatchObject({ status: 'rejected', answer: 'The seal is broken.' });
    expect((await emails('About your return'))[0]).toContain('The seal is broken.');
    expect((await view(number, jar)).returnable!.items).toMatchObject([{ left: 1 }]);
    expect((await ask(number, jar, [[bottle, 1]], broken)).status).toBe(200);
  });

  it('after the check goes back to the customer, and the rest of it is paid', async () => {
    const { jar, number } = await bought([
      [bottle, 1],
      [notebooks, 1],
    ]);
    const free = await stockOf(notebooks);
    const one = await sendBack(
      number,
      jar,
      [
        [bottle, 1],
        [notebooks, 1],
      ],
      [
        [bottle, 'refused'],
        [notebooks, 'good'],
      ],
    );
    const { lines } = await view(number, jar);
    const price = lines.find((line) => line.sku === notebooks)!.pricePaise;
    expect(one).toMatchObject({
      status: 'refund_due',
      answer: 'It was worn.',
      refund: { amountPaise: price },
    });
    expect(await stockOf(bottle)).toEqual({ free: 2, reserved: 0 });
    expect((await stockOf(notebooks)).free).toBe(free.free + 1);

    const other = await bought([[notebooks, 1]]);
    const none = await sendBack(other.number, other.jar, [[notebooks, 1]], [[notebooks, 'refused']]);
    expect(none).toMatchObject({ status: 'sent_back', refund: null, creditNote: null });
  });
});

describe('what can be sent back', () => {
  it('is what arrived in the last 7 days', async () => {
    const order = await buy();
    expect(await codeOf(await ask(order.number, order.jar, [[bottle, 1]]))).toBe('returnTooLate');
    await deliver(order.number);
    const arrived = (days: number) =>
      owner.query(`update shipments set delivered_at = now() - make_interval(days => $1)`, [days]);
    await arrived(8);
    expect((await view(order.number, order.jar)).returnable).toBeNull();
    const late = await ask(order.number, order.jar, [[bottle, 1]], broken);
    expect(await late.json()).toMatchObject({
      error: { code: 'returnTooLate', message: expect.stringContaining('7 days') },
    });
    await arrived(7);
    expect((await ask(order.number, order.jar, [[bottle, 1]])).status).toBe(200);
  });

  it('is never more than was bought, also when two ask together', async () => {
    const { jar, number } = await bought([[bottle, 2]]);
    for (const wrong of [
      [[bottle, 3]],
      [[notebooks, 1]],
      [
        [bottle, 1],
        ['NO-SUCH', 1],
      ],
    ] as Items[])
      expect(await codeOf(await ask(number, jar, wrong))).toBe('returnTooMany');
    const answers = await Promise.all([1, 2, 3].map(() => ask(number, jar, [[bottle, 2]])));
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409, 409]);
    expect((await view(number, jar)).returns).toHaveLength(1);
  });

  it('is only what is at fault, for things that are not taken back otherwise', async () => {
    const set = (yes: boolean) =>
      owner.query(
        `update products set is_returnable = $2 where id = (select product_id from variants where sku = $1)`,
        [notebooks, yes],
      );
    await set(false);
    const { jar, number } = await bought([[notebooks, 1]]).finally(() => set(true));
    // What counted when it was bought still counts.
    expect((await view(number, jar)).returnable!.items).toEqual([
      { sku: notebooks, left: 1, onlyFaults: true },
    ]);
    expect(await codeOf(await ask(number, jar, [[notebooks, 1]]))).toBe('returnOnlyFaults');
    expect((await ask(number, jar, [[notebooks, 1]], broken)).status).toBe(200);
  });
});

describe('who does what', () => {
  it('every step once, in order, by support or the owner', async () => {
    const { jar, number } = await bought([
      [bottle, 1],
      [notebooks, 1],
    ]);
    await ask(number, jar, [
      [bottle, 1],
      [notebooks, 1],
    ]);
    const { id } = await newest(number, jar);
    const all: Conditions = [
      [bottle, 'good'],
      [notebooks, 'good'],
    ];
    expect(await codeOf(await check(id, all))).toBe('returnChanged');
    for (const what of ['approve', 'reject', 'pickup', 'arrived', 'check']) {
      expect((await step(id, what, { answer: 'x' }, packer)).status).toBe(403);
      expect((await step(id, what, { answer: 'x' }, jar)).status).toBe(401);
    }
    const answers = await Promise.all([1, 2].map(() => step(id, 'approve')));
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
    await step(id, 'arrived', {}, boss);
    // One of the two was not looked at.
    expect(await codeOf(await check(id, all.slice(0, 1)))).toBe('returnChanged');
    const checks = await Promise.all([1, 2, 3].map(() => check(id, all)));
    expect(checks.map((answer) => answer.status).sort()).toEqual([200, 409, 409]);
    expect(await rows('select from refunds')).toHaveLength(1);
    expect(await rows('select from credit_notes')).toHaveLength(1);
    expect(await stockOf(bottle)).toEqual({ free: 3, reserved: 0 });
    expect((await desk(number, support)).returnIds).toEqual([{ id, status: 'refund_due' }]);
    expect((await desk(number, boss)).returnIds).toHaveLength(1);
    expect((await step(crypto.randomUUID(), 'approve')).status).toBe(404);
    expect((await step('x', 'approve')).status).toBe(404);
  });

  it('shows the photos to staff and to the customer, and to nobody else', async () => {
    const { jar, number } = await bought([[notebooks, 1]]);
    const plan = (await (await send(`/orders/${number}/returns/photos`, {}, { cookie: jar })).json()) as {
      url: string;
    };
    expect(plan.url).toContain(`/orders/${number}/returns/photos/laptop`);
    const kept = await send(`/orders/${number}/returns/photos/laptop`, null, {
      cookie: jar,
      content: picture,
    });
    const { source } = (await kept.json()) as { source: string };
    expect(source).toMatch(/^zuno\/returns\//);
    await ask(number, jar, [[notebooks, 1]], { ...broken, photos: [source] });
    const { id, photos } = await newest(number, jar);
    expect(photos).toEqual([`/api/orders/${number}/returns/${id}/photos/0`]);
    const mine = photos[0]!.slice(4);
    const answer = await read(mine, jar);
    expect(answer.headers.get('content-type')).toBe('image/jpeg');
    expect(answer.headers.get('cache-control')).toContain('private');
    expect((await read(`/admin/returns/${id}/photos/0`, support)).status).toBe(200);
    expect((await read(`/admin/returns/${id}/photos/1`, support)).status).toBe(404);
    expect((await read(`/admin/returns/${id}/photos/0`, packer)).status).toBe(403);
    expect((await read(mine)).status).toBe(404);
    expect((await read(mine, await signIn(owner, 'ravi@example.com'))).status).toBe(404);

    const open = await buy();
    await pack(open.number);
    const early = await send(`/orders/${open.number}/returns/photos`, {}, { cookie: open.jar });
    expect(early.status).toBe(404);
  });
});

it('the store cannot change a credit note after it is written', async () => {
  const { jar, number } = await bought();
  await sendBack(number, jar, [[bottle, 1]], [[bottle, 'good']]);
  const store = await open(storeUrl);
  for (const query of ['delete from credit_notes', `update credit_notes set number = 'x'`]) {
    await expect(store.query(query)).rejects.toThrow('permission denied');
  }
  await store.end();
});
