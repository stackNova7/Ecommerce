import { describe, expect, it } from 'vitest';
import { connect } from '../../scripts/database.ts';
import { listCustomers, readCustomer, type CustomerSort } from '../../src/db/queries/customers.ts';
import { listStaff, type StaffMember } from '../../src/db/queries/staff.ts';
import type { Db } from '../../src/db/client.ts';
import { errorOf, open, read, send, signIn, storeUrl } from './helpers.ts';
import { address, bottle, notebooks, owner, rows, startFresh, view } from './ordering.ts';
import { bought, emails, sendBack } from './sending-back.ts';
import { act, boss, buy, buyInCash, packer, startStaff, support } from './staff.ts';

startFresh();
startStaff();

/** Asks the database with the limited account of the store. */
async function ask<T>(work: (db: Db) => Promise<T>): Promise<T> {
  const { client, db } = await connect(storeUrl);
  try {
    return await work(db);
  } finally {
    await client.end();
  }
}

describe('staff', () => {
  const give = (email: string, role: string, cookie = boss) =>
    send('/admin/staff', { email, role }, { cookie, method: 'PUT' });
  const remove = (id: string, cookie = boss) => send(`/admin/staff/${id}`, {}, { cookie, method: 'DELETE' });
  const staffOf = async (answer: Response) => ((await answer.json()) as { staff: StaffMember[] }).staff;
  const idOf = async (email: string) =>
    (await rows('select id from users where email = $1', email))[0].id as string;

  it('are added with an email, and can work at once', async () => {
    const staff = await staffOf(await give('Ravi@Example.com', 'packer'));
    expect(staff.map(({ email, role }) => [email, role])).toEqual([
      ['owner@example.com', 'owner'],
      ['support@example.com', 'support'],
      ['packer@example.com', 'packer'],
      ['ravi@example.com', 'packer'],
    ]);
    expect(staff[3]).toMatchObject({ since: expect.any(Number), lastSeen: null });
    const [email] = await emails('You now work at ZUNO: Packer');
    expect(email).toContain('/admin/orders');
    expect(email).not.toMatch(/\{\w+\}/);
    const ravi = await signIn(owner, 'ravi@example.com');
    expect((await read('/admin/orders', ravi)).status).toBe(200);
    expect((await read('/admin/coupons', ravi)).status).toBe(403);
  });

  it('get another role or lose it, and it holds from the next press of a button', async () => {
    await give('packer@example.com', 'support');
    expect((await act('ZN00000000', 'pack', packer)).status).toBe(403);
    expect(await emails('You now work at ZUNO')).toHaveLength(1);
    // Saying it again changes nothing and sends nothing.
    await give('packer@example.com', 'support');
    expect(await emails('You now work at ZUNO')).toHaveLength(1);
    await remove(await idOf('packer@example.com'));
    expect((await read('/admin/orders', packer)).status).toBe(403);
    expect((await ask(listStaff)).map((one) => one.email)).not.toContain('packer@example.com');
    expect(
      (
        await rows(`select action, name, changes from audit_log where kind = 'staff' order by created_at`)
      ).map(({ action, name, changes }) => [action, name, changes[0].was, changes[0].now]),
    ).toEqual([
      ['changed', 'packer@example.com', 'packer', 'support'],
      ['removed', 'packer@example.com', 'support', null],
    ]);
  });

  it('are changed only by an owner who has just signed in, and never by themselves', async () => {
    for (const cookie of [packer, support])
      expect((await give('ravi@example.com', 'owner', cookie)).status).toBe(403);
    expect((await give('not an email', 'owner')).status).toBe(400);
    const mine = await idOf('owner@example.com');
    for (const answer of [await give('owner@example.com', 'packer'), await remove(mine)])
      expect([answer.status, await errorOf(answer)]).toEqual([409, 'staffSelf']);
    await owner.query(`update sessions set created_at = created_at - interval '2 hours'`);
    const old = await give('ravi@example.com', 'packer');
    expect([old.status, await errorOf(old)]).toEqual([401, 'signInAgain']);
  });

  it('always keep one owner, also when two remove each other in the same moment', async () => {
    await give('second@example.com', 'owner');
    const second = await signIn(owner, 'second@example.com');
    const ids = [await idOf('second@example.com'), await idOf('owner@example.com')] as const;
    await Promise.all([remove(ids[0], boss), remove(ids[1], second)]);
    const left = (await ask(listStaff)).filter((one) => one.role === 'owner');
    expect(left).toHaveLength(1);
  });
});

describe('customers', () => {
  const list = (words = '', sort: CustomerSort = 'newest') =>
    ask((db) => listCustomers(db, { words, sort }, 10, 0));

  it('are everyone who bought something, with what they really paid', async () => {
    const first = await bought([[bottle, 2]]);
    await sendBack(first.number, first.jar, [[bottle, 1]], [[bottle, 'good']]);
    const cancelled = await buy([[notebooks, 1]]);
    await act(cancelled.number, 'cancel', boss);
    const other = await buyInCash([[notebooks, 1]]);
    await owner.query(
      `update orders set email = 'ravi@example.com', address = jsonb_set(address, '{name}', '"Ravi Iyer"')
       where number = $1`,
      [other.number],
    );
    // A cart that was never paid makes nobody a customer.
    await owner.query(`update orders set email = 'asha@example.com' where email <> 'ravi@example.com'`);

    const [back] = await rows(
      'select sum(amount_paise)::int as paise from refunds where reason = $1',
      'returned',
    );
    const paid = (await view(first.number, first.jar)).totalPaise - back.paise;
    const found = await list();
    expect(found.map(({ email, orders }) => [email, orders])).toEqual([
      ['ravi@example.com', 1],
      ['asha@example.com', 2],
    ]);
    expect(found[1]).toMatchObject({
      name: 'Asha Rao',
      city: address.city,
      hasAccount: false,
      spentPaise: paid,
      cancelled: 1,
      cameBack: 0,
      orderNumber: cancelled.number,
    });
    expect((await list('', 'spent'))[0]!.email).toBe('asha@example.com');
  });

  it('are found by name, email and the end of a phone number', async () => {
    await buy();
    for (const words of ['asha', 'RAO', 'asha@ex', '98765 43210', '+91 98765 43210', '43210'])
      expect((await list(words)).length, words).toBe(1);
    for (const words of ['ravi', '11111', '%', '_sha']) expect(await list(words), words).toEqual([]);
  });

  it('have a page with their orders, whoever asks with any of their order numbers', async () => {
    const one = await buy();
    const two = await buy();
    const page = (await ask((db) => readCustomer(db, one.number)))!;
    expect(page.customer.orders).toBe(2);
    expect(page.orders.map((order) => order.number)).toEqual([two.number, one.number]);
    expect(await ask((db) => readCustomer(db, 'ZN00000000'))).toBeNull();
  });
});

it('the store itself cannot change or empty the change log', async () => {
  await send('/admin/staff', { email: 'ravi@example.com', role: 'packer' }, { cookie: boss, method: 'PUT' });
  const store = await open(storeUrl);
  for (const query of [`update audit_log set name = ''`, 'delete from audit_log'])
    await expect(store.query(query)).rejects.toThrow(/permission denied/);
  await store.end();
});
