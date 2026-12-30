import type { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest';
import { withDb } from '../../src/db/client.ts';
import { findProduct, listProducts, listZones } from '../../src/db/queries/catalogue.ts';
import { open, ownerUrl, storeUrl } from './helpers.ts';

let store: Client;
let owner: Client;
beforeAll(async () => {
  [store, owner] = await Promise.all([open(storeUrl), open(ownerUrl)]);
});
afterAll(() => Promise.all([store.end(), owner.end()]));

const variantId = async (sku: string) =>
  (await store.query('select id from variants where sku = $1', [sku])).rows[0].id as string;

describe('rules the database keeps', () => {
  beforeEach(() => store.query('begin'));
  afterEach(() => store.query('rollback'));

  it('never reserves more than there is', async () => {
    const id = await variantId('BTL-1L-SND');
    await store.query('update stock set reserved = on_hand where variant_id = $1', [id]);
    await expect(
      store.query('update stock set reserved = reserved + 1 where variant_id = $1', [id]),
    ).rejects.toThrow('stock_covers_reserved');
  });

  it('never has a negative reservation', async () => {
    const id = await variantId('BTL-1L-SND');
    await expect(store.query('update stock set reserved = -1 where variant_id = $1', [id])).rejects.toThrow(
      'stock_reserved_not_negative',
    );
  });

  it('refuses a price of zero', async () => {
    await expect(store.query("update variants set price_paise = 0 where sku = 'NTB-A5-3'")).rejects.toThrow(
      'variants_price_positive',
    );
  });

  it('refuses a price above the MRP', async () => {
    await expect(
      store.query("update variants set price_paise = 150000 where sku = 'BTL-1L-BLU'"),
    ).rejects.toThrow('variants_mrp_not_below_price');
  });

  it('refuses a delivery area that is not digits', async () => {
    await expect(
      store.query("insert into delivery_prefixes select '56x', id from delivery_zones limit 1"),
    ).rejects.toThrow('delivery_prefixes_digits');
  });
});

describe('price history', () => {
  it('records each new price once and closes the old one', async () => {
    const id = await variantId('NTB-A5-3');
    await store.query('update variants set price_paise = 79900 where id = $1', [id]);
    await store.query('update variants set price_paise = 79900, position = 1 where id = $1', [id]);
    const { rows } = await store.query(
      'select price_paise, ends_at is null as open from price_history where variant_id = $1 order by starts_at',
      [id],
    );
    expect(rows).toEqual([
      { price_paise: 89900, open: false },
      { price_paise: 79900, open: true },
    ]);
  });

  it.each([
    'update price_history set price_paise = 1',
    'delete from price_history',
    'insert into price_history (variant_id, price_paise) select id, 1 from variants',
  ])('cannot be changed by the store: %s', async (query) => {
    await expect(store.query(query)).rejects.toThrow('permission denied');
  });
});

describe('access', () => {
  it('does not let the store change tables', async () => {
    await expect(store.query('create table extra (id int)')).rejects.toThrow('permission denied');
    await expect(store.query('drop table products')).rejects.toThrow('must be owner');
  });

  it('locks every table against accounts that are not the store', async () => {
    const { rows } = await owner.query(
      "select tablename from pg_tables where schemaname = 'public' and not rowsecurity",
    );
    expect(rows).toEqual([]);
  });
});

describe('catalogue', () => {
  const withStore = <T>(work: Parameters<typeof withDb<T>>[1]) =>
    withDb({ connectionString: storeUrl }, work);

  it('lists live products with their lowest price and first picture', async () => {
    const products = await withStore(listProducts);
    expect(products).toHaveLength(6);
    expect(products.find((product) => product.slug === 'steel-bottle-1-litre')).toEqual({
      slug: 'steel-bottle-1-litre',
      name: 'Steel bottle, 1 litre',
      pricePaise: 129900,
      picture: { source: '/samples/bottle-blue.webp', alt: 'Blue steel bottle' },
    });
  });

  it('reads a product with versions, stock and pictures', async () => {
    const product = await withStore((db) => findProduct(db, 'steel-bottle-1-litre'));
    expect(product?.showGst).toBe(false);
    expect(product?.pictures).toHaveLength(5);
    expect(product?.versions.map(({ colour, stock, picture }) => [colour, stock.kind, picture])).toEqual([
      ['Blue', 'in_stock', 0],
      ['Sand', 'few', 1],
      ['Moss', 'sold_out', 2],
    ]);
  });

  it('hides products that are not on sale', async () => {
    await owner.query("update products set status = 'draft' where slug = 'table-lamp'");
    try {
      expect(await withStore((db) => findProduct(db, 'table-lamp'))).toBeNull();
      expect((await withStore(listProducts)).map((product) => product.slug)).not.toContain('table-lamp');
    } finally {
      await owner.query("update products set status = 'live' where slug = 'table-lamp'");
    }
  });

  it('finds nothing for an unknown or strange name', async () => {
    expect(await withStore((db) => findProduct(db, "x' or '1'='1"))).toBeNull();
  });

  it('reads delivery areas', async () => {
    expect((await withStore(listZones)).map((zone) => [zone.prefixes, zone.chargePaise])).toEqual([
      [['56'], 4900],
      [['57', '58', '59'], 6900],
    ]);
  });
});
