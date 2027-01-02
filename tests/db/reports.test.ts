import { afterEach, describe, expect, it } from 'vitest';
import { connect } from '../../scripts/database.ts';
import type { Db } from '../../src/db/client.ts';
import { listLog } from '../../src/db/queries/audit.ts';
import type { EditorProduct } from '../../src/db/queries/products.ts';
import { listLowStock, listStuckJobs, readReport } from '../../src/db/queries/reports.ts';
import { periodOf } from '../../src/domain/report.ts';
import { read, send, storeUrl } from './helpers.ts';
import {
  bottle,
  bring,
  notebooks,
  owner,
  pay,
  place,
  rows,
  setStock,
  shop,
  startFresh,
  stockOf,
  view,
} from './ordering.ts';
import { bought, lists, sendBack, sendMoney } from './sending-back.ts';
import { act, boss, buy, buyInCash, deliver, pack, packer, parcel, startStaff, support } from './staff.ts';

startFresh();
startStaff();

async function ask<T>(work: (db: Db) => Promise<T>): Promise<T> {
  const { client, db } = await connect(storeUrl);
  try {
    return await work(db);
  } finally {
    await client.end();
  }
}
const report = (period: Parameters<typeof periodOf>[0] = '7') =>
  ask((db) => readReport(db, periodOf(period, Date.now())));

describe('the report', () => {
  it('adds up: money and pieces, for orders that stay and orders that end', async () => {
    const online = await bought([
      [bottle, 2],
      [notebooks, 1],
    ]);
    await sendBack(online.number, online.jar, [[bottle, 1]], [[bottle, 'good']], { reason: 'changed_mind' });
    const [refund] = (await lists()).waiting;
    await sendMoney(refund!.id);
    const cash = await buyInCash([[notebooks, 2]]);
    await deliver(cash.number);
    const gone = await buy([[notebooks, 1]]);
    await act(gone.number, 'cancel', boss);
    const refused = await buyInCash([[notebooks, 1]]);
    await pack(refused.number);
    await act(refused.number, 'send', packer, parcel);
    const back = await act(refused.number, 'came-back', boss, {
      items: [{ sku: notebooks, condition: 'good' }],
    });
    expect(back.status).toBe(200);

    const totals = await Promise.all([view(online.number, online.jar), view(cash.number, cash.jar)]);
    const sold = totals[0].totalPaise + totals[1].totalPaise;
    const found = await report();
    expect(found).toMatchObject({
      orders: 2,
      cash: 1,
      soldPaise: sold,
      backPaise: refund!.amountPaise,
      cancelled: 1,
      cameBack: 1,
      returns: [{ reason: 'changed_mind', count: 1, pieces: 1 }],
      failed: [],
    });
    expect(found.columns).toHaveLength(7);
    expect(found.columns.at(-1)).toMatchObject({ orders: 2, paise: sold });
    expect(found.best.map(({ pieces, back }) => [pieces, back])).toEqual([
      [3, 0],
      [2, 1],
    ]);
    // 3 bottles less one that was kept, and 20 notebooks less the three that were.
    expect([await stockOf(bottle), await stockOf(notebooks)]).toEqual([
      { free: 2, reserved: 0 },
      { free: 17, reserved: 0 },
    ]);
    const year = await report('year');
    expect([year.orders, year.soldPaise, year.columns.at(-1)!.paise]).toEqual([2, sold, sold]);
  });

  it('leaves out what was confirmed before the period', async () => {
    const { number } = await buy();
    await owner.query(
      `update invoices set issued_at = issued_at - interval '8 days'
       where order_id = (select id from orders where number = $1)`,
      [number],
    );
    expect(await report()).toMatchObject({ orders: 0, soldPaise: 0, best: [] });
    expect((await report('30')).orders).toBe(1);
  });

  it('says which payments failed, and how many were paid after all', async () => {
    const jar = await shop();
    const placed = await place(jar);
    await pay(placed, { succeeds: false, notify: true });
    await pay(placed, { succeeds: false, notify: true });
    const before = await report();
    expect(before.failed.reduce((sum, row) => sum + row.tries, 0)).toBe(2);
    expect(before.failed[0]!.paidAfter).toBe(0);
    const { result } = await pay(placed);
    await bring(placed.number, result, jar);
    expect((await report()).failed[0]!.paidAfter).toBe(1);
  });

  it('warns of what is running out', async () => {
    await setStock(notebooks, 2);
    const low = await ask((db) => listLowStock(db));
    expect(low[0]).toMatchObject({ sku: notebooks, left: 2 });
    expect(low.map((row) => row.sku)).toContain(bottle);
  });
});

describe('work the store has given up on', () => {
  const stick = async (type: string, content: object) =>
    (
      await rows(
        `insert into jobs (type, key, content, attempts, last_error) values ($1, $1, $2, 8, 'No answer') returning id`,
        type,
        content,
      )
    )[0].id as string;
  const again = (id: string, cookie = boss) => send(`/admin/jobs/${id}/again`, {}, { cookie });

  it('is listed without the text of an email, and tried again by the owner only', async () => {
    const id = await stick('email', { to: 'asha@example.com', subject: 'Hello', text: 'Secret words' });
    const stuck = await ask(listStuckJobs);
    expect(stuck).toMatchObject([{ id, type: 'email', about: 'Hello', lastError: 'No answer' }]);
    expect(JSON.stringify(stuck)).not.toMatch(/Secret|asha/);
    expect((await again(id, support)).status).toBe(403);
    expect(await (await again(id)).json()).toEqual({ worked: true });
    expect(await rows(`select body from dev_emails where subject = 'Hello'`)).toHaveLength(1);
    expect((await again(id)).status).toBe(404);
  });

  it('says when it fails once more, and goes on trying', async () => {
    // No complaint has this id, so the email cannot be written.
    const id = await stick('complaint_email', { complaintId: 'x', messageId: 'x' });
    expect(await (await again(id)).json()).toEqual({ worked: false });
    expect(await rows('select attempts from jobs where id = $1', id)).toEqual([{ attempts: 1 }]);
    expect(await ask(listStuckJobs)).toEqual([]);
  });
});

describe('the change log', () => {
  afterEach(() => owner.query(`update sellers set legal_name = null, address = null`));
  const log = () => ask((db) => listLog(db, null, 20, 0));
  const put = (path: string, body: object) => send(path, body, { cookie: boss, method: 'PUT' });

  it('has who changed what, and nothing when nothing changed', async () => {
    const business = { legalName: 'ZUNO Stores', address: '1 MG Road, Bengaluru' };
    await put('/admin/business', business);
    await put('/admin/business', business);
    expect(await log()).toMatchObject([
      {
        kind: 'business',
        action: 'changed',
        by: 'owner@example.com',
        changes: [
          { field: 'legalName', was: null, now: 'ZUNO Stores' },
          { field: 'address', was: null, now: '1 MG Road, Bengaluru' },
        ],
      },
    ]);
  });

  it('follows a coupon and a delivery area from first to last', async () => {
    const coupon = {
      kind: 'percent',
      value: 10,
      firstDay: '2027-01-01',
      lastDay: '2027-01-31',
      isActive: true,
    };
    const made = await send('/admin/coupons', { code: 'LOG10', ...coupon }, { cookie: boss });
    const { id } = (await made.json()) as { id: string };
    await put(`/admin/coupons/${id}`, { ...coupon, value: 15 });
    const area = { chargePaise: 9900, daysMin: 3, daysMax: 5, cashAllowed: false, isActive: true };
    const added = await send(
      '/admin/delivery/zones',
      { name: 'Hills', prefixes: ['571201'], ...area },
      { cookie: boss },
    );
    expect(added.status).toBe(200);
    const zone = ((await added.json()) as { id: string }).id;
    await send(`/admin/delivery/zones/${zone}`, {}, { cookie: boss, method: 'DELETE' });
    const entries = (await log()).toReversed();
    expect(entries.map(({ kind, action, name }) => [kind, action, name])).toEqual([
      ['coupon', 'added', 'LOG10'],
      ['coupon', 'changed', 'LOG10'],
      ['zone', 'added', 'Hills'],
      ['zone', 'removed', 'Hills'],
    ]);
    expect(entries[1]!.changes).toEqual([{ field: 'percent', of: null, was: 10, now: 15 }]);
    expect(entries[0]!.changes).toContainEqual({ field: 'lastDay', of: null, was: null, now: '2027-01-31' });
  });

  it('names the version whose stock was changed, and leaves out a save that was refused', async () => {
    const [{ id }] = await rows(
      'select p.id from products p join variants v on v.product_id = p.id where v.sku = $1',
      notebooks,
    );
    const productOf = async () =>
      ((await (await read(`/admin/products/${id}`, boss)).json()) as { product: EditorProduct }).product;
    const save = async (onHand: number, changedAt?: string) => {
      const product = await productOf();
      const versions = product.versions.map((version) => ({
        ...version,
        was: version.sku,
        onHand: version.sku === notebooks ? onHand : version.onHand,
        onHandBefore: version.onHand,
      }));
      return put(`/admin/products/${id}`, {
        changedAt: changedAt ?? product.changedAt,
        product: { ...product, versions },
      });
    };
    expect((await save(35)).status).toBe(200);
    expect((await save(40, new Date(0).toISOString())).status).toBe(409);
    expect((await log()).map((entry) => entry.changes)).toEqual([
      [{ field: 'onHand', of: notebooks, was: 20, now: 35 }],
    ]);
  });
});
