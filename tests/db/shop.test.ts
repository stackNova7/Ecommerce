import type { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withDb } from '../../src/db/client.ts';
import { findProducts, listChoices, listDepartments, listFilters } from '../../src/db/queries/shop.ts';
import { readShopQuery } from '../../src/domain/shop.ts';
import { open, ownerUrl, storeUrl } from './helpers.ts';

const store = { connectionString: storeUrl };
let owner: Client;
beforeAll(async () => {
  owner = await open(ownerUrl);
});
afterAll(() => owner.end());

const shop = (address: string, department: string | null = null) =>
  withDb(store, async (db) => {
    const details = department ? await listFilters(db, department) : [];
    return findProducts(db, department, readShopQuery(new URLSearchParams(address), details));
  });
const slugs = async (address: string, department: string | null = null) =>
  (await shop(address, department)).items.map((item) => item.slug);

describe('search', () => {
  it.each([
    ['bottle', 'steel-bottle-1-litre'],
    ['botle', 'steel-bottle-1-litre'],
    ['bottel', 'steel-bottle-1-litre'],
    ['BOTTLE  steel', 'steel-bottle-1-litre'],
    ['ketle', 'electric-kettle-1-litre'],
    ['electrik kettel', 'electric-kettle-1-litre'],
    ['speeker', 'portable-speaker'],
    ['spekar', 'portable-speaker'],
    ['notbook', 'notebooks-set-of-3'],
    ['stationary', 'notebooks-set-of-3'],
    ['lampe', 'table-lamp'],
    ['a lamp for the table', 'table-lamp'],
    ['mugs', 'stoneware-mugs-pair'],
    ['KTL-1L-GRN', 'electric-kettle-1-litre'],
    ['रसोई', 'electric-kettle-1-litre'],
    ['moss', 'steel-bottle-1-litre'],
  ])('finds the right product first for “%s”', async (words, first) =>
    expect((await slugs(`q=${encodeURIComponent(words)}`))[0]).toBe(first),
  );

  it('leaves out products that only look a little alike', async () => {
    expect(await slugs('q=kettle')).toEqual(['electric-kettle-1-litre']);
    expect(await slugs('q=bottle')).toEqual(['steel-bottle-1-litre']);
  });
  it.each(['laptop', 'shoes', 'xyzzy', "'; drop table products; --"])(
    'finds nothing for “%s”',
    async (words) => expect(await slugs(`q=${encodeURIComponent(words)}`)).toEqual([]),
  );
  it('treats a search without words as no search', async () =>
    expect(await slugs(`q=${encodeURIComponent('% \\ (((')}`)).toHaveLength(6));
  it('says when nothing matched exactly', async () => {
    expect((await shop('q=bottle')).exact).toBe(true);
    expect((await shop('q=botle')).exact).toBe(false);
  });
  it('follows a change of name, colour or department at once', async () => {
    await owner.query('begin');
    const find = async (words: string) => {
      const { rows } = await owner.query('select slug from products where strpos(search_text, $1) > 0', [
        words,
      ]);
      return rows.map((row) => row.slug);
    };
    await owner.query("update products set name_en = 'Desk light' where slug = 'table-lamp'");
    expect(await find('desk light')).toEqual(['table-lamp']);
    await owner.query(`update variants set options = '{"colour":"Turquoise"}' where sku = 'LMP-TBL-BRK'`);
    expect(await find('turquoise')).toEqual(['table-lamp']);
    await owner.query("update variants set is_active = false where sku = 'LMP-TBL-BRK'");
    expect(await find('turquoise')).toEqual([]);
    await owner.query("update categories set name_en = 'Illumination' where slug = 'lighting'");
    expect(await find('illumination')).toEqual(['table-lamp']);
    await owner.query('rollback');
  });
});

describe('filters', () => {
  it('lists live products with their lowest price and first picture', async () => {
    const { items, total } = await shop('');
    expect(total).toBe(6);
    expect(items.find((item) => item.slug === 'steel-bottle-1-litre')).toEqual({
      slug: 'steel-bottle-1-litre',
      name: 'Steel bottle, 1 litre',
      pricePaise: 129900,
      sku: null,
      picture: { source: '/samples/bottle-blue.webp', alt: 'Blue steel bottle' },
    });
  });
  it('keeps to the department', async () => {
    expect(await slugs('', 'kitchen')).toEqual(['electric-kettle-1-litre']);
    expect(await slugs('', 'nowhere')).toEqual([]);
  });
  it('filters by price and shows the version that fits', async () => {
    const { items } = await shop('min=1350&max=1500');
    expect(items).toEqual([
      expect.objectContaining({ slug: 'steel-bottle-1-litre', sku: 'BTL-1L-MOS', pricePaise: 139900 }),
    ]);
    expect(items[0]!.picture?.source).toBe('/samples/bottle-moss.webp');
  });
  it('needs one version to fit every filter', async () => {
    // Moss is sold out, so it cannot be both Moss and in stock.
    expect(await slugs('colour=Moss')).toEqual(['steel-bottle-1-litre']);
    expect(await slugs('colour=Moss&stock=1')).toEqual([]);
    expect(await slugs('colour=Moss&colour=Sand&stock=1')).toEqual(['steel-bottle-1-litre']);
  });
  it('filters by the details of a department', async () => {
    expect(await slugs('d.capacity.min=900', 'travel')).toEqual(['steel-bottle-1-litre']);
    expect(await slugs('d.capacity.min=1001', 'travel')).toEqual([]);
    expect(await slugs('d.material=Steel&d.material=Glass', 'travel')).toEqual(['steel-bottle-1-litre']);
    expect(await slugs('d.material=Glass', 'travel')).toEqual([]);
    expect(await slugs('d.dimmer=1', 'lighting')).toEqual(['table-lamp']);
  });
  it('filters by country', async () => {
    expect(await slugs('from=India')).toHaveLength(6);
    expect(await slugs('from=Japan')).toEqual([]);
  });
  it('sorts by price', async () => {
    const up = (await shop('sort=price_low')).items.map((item) => item.pricePaise);
    expect(up).toEqual([...up].sort((a, b) => a - b));
    const down = (await shop('sort=price_high')).items.map((item) => item.pricePaise);
    expect(down).toEqual([...up].reverse());
  });
  it('offers only choices that find something', async () => {
    const choices = await withDb(store, (db) => listChoices(db, 'travel'));
    expect(choices).toEqual({ colours: ['Blue', 'Moss', 'Sand'], origins: ['India'] });
    expect((await withDb(store, listDepartments)).map((item) => item.slug)).toEqual([
      'lighting',
      'audio',
      'kitchen',
      'table',
      'stationery',
      'travel',
    ]);
  });
  it('hides drafts and archived products', async () => {
    await owner.query("update products set status = 'draft' where slug = 'table-lamp'");
    expect(await slugs('q=lamp')).toEqual([]);
    expect(await slugs('')).toHaveLength(5);
    await owner.query("update products set status = 'live' where slug = 'table-lamp'");
  });
});
