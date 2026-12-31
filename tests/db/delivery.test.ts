import type { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connect } from '../../scripts/database.ts';
import { makeStaff } from '../../scripts/people.ts';
import type { EditorZone } from '../../src/db/queries/delivery.ts';
import type { DeliveryRule } from '../../src/domain/delivery-input.ts';
import type { Zone } from '../../src/domain/delivery.ts';
import { errorOf, open, ownerUrl, read, send, signIn } from './helpers.ts';

let owner: Client;
let cookie: string;
let packer: string;
beforeAll(async () => {
  owner = await open(ownerUrl);
  const { client, db } = await connect(ownerUrl);
  await makeStaff(db, 'delivery@example.com', 'owner');
  await makeStaff(db, 'delivery-packer@example.com', 'packer');
  await client.end();
  await owner.query('truncate rate_limits');
  cookie = await signIn(owner, 'delivery@example.com');
  packer = await signIn(owner, 'delivery-packer@example.com');
});
const clean = async () => {
  await owner.query(`delete from delivery_zones where name not in ('Bengaluru area', 'Rest of Karnataka')`);
  await owner.query('delete from settings');
};
beforeEach(clean);
afterAll(async () => {
  await clean();
  await owner.end();
});

const zone = (part: Partial<EditorZone> = {}) => ({
  name: 'Airport',
  chargePaise: 9900,
  daysMin: 1,
  daysMax: 1,
  cashAllowed: false,
  isActive: true,
  prefixes: ['560300'],
  ...part,
});
const add = (input: unknown) => send('/admin/delivery/zones', input, { cookie });
const change = (id: string, input: unknown) =>
  send(`/admin/delivery/zones/${id}`, input, { cookie, method: 'PUT' });
const limit = (rule: unknown) => send('/admin/delivery', rule, { cookie, method: 'PUT' });
const all = async () =>
  (await (await read('/admin/delivery', cookie)).json()) as { zones: EditorZone[]; rule: DeliveryRule };
const shown = async () =>
  ((await (await read('/delivery/zones')).json()) as { zones: Zone[] }).zones.map((item) => item.prefixes);
const fieldsOf = async (response: Response) =>
  ((await response.json()) as { error: { fields: Record<string, string> } }).error.fields;

describe('delivery areas', () => {
  it('can be added, changed and removed by the owner', async () => {
    const added = await add(zone());
    const { id } = (await added.json()) as { id: string };
    expect(await shown()).toEqual([['56'], ['57', '58', '59'], ['560300']]);
    expect((await all()).zones.at(-1)).toEqual({ id, ...zone() });

    expect((await change(id, zone({ prefixes: ['560017', '560037'], isActive: false }))).status).toBe(200);
    expect((await all()).zones.at(-1)).toMatchObject({ prefixes: ['560017', '560037'], isActive: false });

    const gone = await send(`/admin/delivery/zones/${id}`, {}, { cookie, method: 'DELETE' });
    expect(gone.status).toBe(200);
    expect(await shown()).toEqual([['56'], ['57', '58', '59']]);
    expect((await owner.query(`select 1 from delivery_prefixes where prefix = '560017'`)).rowCount).toBe(0);
    expect((await change(id, zone())).status).toBe(404);
    expect((await send(`/admin/delivery/zones/${id}`, {}, { cookie, method: 'DELETE' })).status).toBe(404);
    expect((await change('nothing', zone())).status).toBe(404);
  });
  it('charge what the owner sets, at once in the cart', async () => {
    const line = { sku: 'NTB-A5-3', pincode: '560300' };
    const guest = await send('/cart/items', line);
    const jar = guest.headers.getSetCookie()[0]!.split(';')[0]!;
    const total = async () => {
      const { cart } = (await (await read('/cart', jar)).json()) as {
        cart: { totalPaise: number; delivery: object };
      };
      return [cart.totalPaise, cart.delivery];
    };
    expect((await total())[0]).toBe(89900 + 4900);
    const { id } = (await (await add(zone({ chargePaise: 0 }))).json()) as { id: string };
    expect(await total()).toEqual([
      89900,
      { status: 'served', chargePaise: 0, daysMin: 1, daysMax: 1, cashAllowed: false },
    ]);
    await change(id, zone({ isActive: false }));
    expect(await total()).toEqual([89900, { status: 'not_served' }]);
  });
  it('never share a pincode', async () => {
    const refused = await add(zone({ prefixes: ['57', '58', '560300'] }));
    expect(refused.status).toBe(409);
    expect((await fieldsOf(refused))['prefixes']).toBe(
      '57, 58 already belongs to Rest of Karnataka. Take it out there first.',
    );
    const both = await Promise.all([add(zone()), add(zone({ name: 'Terminal 2' }))]);
    expect(both.map((answer) => answer.status).sort()).toEqual([200, 409]);
  });
  it('stay inside the home state until the limit is lifted', async () => {
    expect((await all()).rule).toEqual({ homeState: 'Karnataka', homeStateOnly: true });
    const refused = await add(zone({ prefixes: ['560300', '600'] }));
    expect(refused.status).toBe(409);
    expect((await fieldsOf(refused))['prefixes']).toMatch(/^600 is not only in Karnataka/);

    expect((await limit({ homeState: 'Karnataka', homeStateOnly: false })).status).toBe(200);
    expect((await add(zone({ prefixes: ['560300', '600'] }))).status).toBe(200);
    expect(await shown()).toContainEqual(['560300', '600']);

    // The limit works at once on areas that are already there.
    await limit({ homeState: 'Karnataka', homeStateOnly: true });
    expect(await shown()).toContainEqual(['560300']);
    await limit({ homeState: 'Tamil Nadu', homeStateOnly: true });
    expect(await shown()).toEqual([['600']]);
  });
  it('explain what is wrong with a form', async () => {
    const refused = await add(zone({ name: '', daysMin: 5, prefixes: ['56', 'x', '0'] }));
    expect(refused.status).toBe(400);
    expect(Object.keys(await fieldsOf(refused)).sort()).toEqual(['daysMax', 'name', 'prefixes']);
    expect((await limit({ homeState: 'Atlantis', homeStateOnly: true })).status).toBe(400);
  });
  it('are only for the owner', async () => {
    const { id } = (await all()).zones[0]!;
    for (const who of [undefined, packer]) {
      const as = who ? { cookie: who } : {};
      const status = who ? 403 : 401;
      expect((await read('/admin/delivery', who)).status).toBe(status);
      expect((await send('/admin/delivery/zones', zone(), as)).status).toBe(status);
      for (const [path, method] of [
        ['/admin/delivery', 'PUT'],
        [`/admin/delivery/zones/${id}`, 'PUT'],
        [`/admin/delivery/zones/${id}`, 'DELETE'],
      ] as const) {
        expect((await send(path, zone(), { ...as, method })).status).toBe(status);
      }
    }
    expect((await all()).zones).toHaveLength(2);
    const other = await send('/admin/delivery/zones', zone(), { cookie, origin: 'https://bad.example' });
    expect(await errorOf(other)).toBe('request');
  });
});
