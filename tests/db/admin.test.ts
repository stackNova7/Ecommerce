import type { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connect, prepareDatabase, recreateDatabase } from '../../scripts/database.ts';
import { makeStaff } from '../../scripts/people.ts';
import { addSamples } from '../../scripts/samples.ts';
import type { ImportAnswer } from '../../src/db/queries/import.ts';
import type { EditorDepartment, EditorProduct } from '../../src/db/queries/products.ts';
import { errorOf, open, ownerUrl, read, send, signIn, testDatabase } from './helpers.ts';

let owner: Client;
let cookie: string;
let packer: string;
let travel: EditorDepartment;

beforeAll(async () => {
  // These tests change many products, so they start from a fresh shop and leave one behind.
  await freshShop();
  owner = await open(ownerUrl);
  const { client, db } = await connect(ownerUrl);
  await makeStaff(db, 'owner@example.com', 'owner');
  await makeStaff(db, 'packer@example.com', 'packer');
  await client.end();
  cookie = await signIn(owner, 'owner@example.com');
  packer = await signIn(owner, 'packer@example.com');
  travel = (await departments()).find((item) => item.slug === 'travel')!;
});
afterAll(async () => {
  await owner.end();
  await freshShop();
});

async function freshShop() {
  const url = await recreateDatabase(testDatabase);
  await prepareDatabase(url);
  const { client, db } = await connect(url);
  await addSamples(db);
  await client.end();
}

const departments = async () =>
  ((await (await read('/admin/departments', cookie)).json()) as { departments: EditorDepartment[] })
    .departments;
const productOf = async (id: string) =>
  ((await (await read(`/admin/products/${id}`, cookie)).json()) as { product: EditorProduct }).product;
const idOf = async (slug: string) =>
  (await owner.query('select id from products where slug = $1', [slug])).rows[0].id as string;
const problemsOf = async (response: Response) =>
  ((await response.json()) as { error: { fields: Record<string, string> } }).error.fields;

const version = (sku: string, extra = {}) => ({
  sku,
  options: {},
  pricePaise: 50000,
  onHand: 5,
  ...extra,
});
const picture = { source: '/samples/lamp.webp', alt: 'A lamp' };
const make = (extra = {}) => ({
  name: 'Lunch box',
  departmentId: travel.id,
  description: 'Two steel layers with a lid that locks.',
  countryOfOrigin: 'India',
  isReturnable: true,
  status: 'live',
  versions: [version('LUN-1')],
  pictures: [picture],
  ...extra,
});
const add = (product: unknown) => send('/admin/products', product, { cookie });
const change = async (id: string, edit: (product: EditorProduct) => object) => {
  const product = await productOf(id);
  const kept = {
    ...product,
    versions: product.versions.map((item) => ({ ...item, was: item.sku, onHandBefore: item.onHand })),
  };
  return send(
    `/admin/products/${id}`,
    { changedAt: product.changedAt, product: { ...kept, ...edit(product) } },
    { cookie, method: 'PUT' },
  );
};
const added = async (product: unknown) => {
  const response = await add(product);
  expect(response.status).toBe(200);
  return (await response.json()) as { id: string; slug: string };
};

describe('who may change products', () => {
  it('only the owner', async () => {
    const id = await idOf('table-lamp');
    for (const [path, method] of [
      ['/admin/products', 'POST'],
      [`/admin/products/${id}`, 'PUT'],
      ['/admin/departments', 'POST'],
      ['/admin/photos', 'POST'],
    ] as const) {
      expect((await send(path, {}, { method })).status).toBe(401);
      expect((await send(path, {}, { method, cookie: packer })).status).toBe(403);
    }
    expect((await read(`/admin/products/${id}`, packer)).status).toBe(403);
    expect((await read('/admin/stock', packer)).status).toBe(200);
  });
});

describe('products', () => {
  it('are added with versions, photos, details and stock', async () => {
    const { id, slug } = await added(
      make({
        name: 'Lunch box, 2 layers',
        attributes: { capacity: 900, material: 'Steel', unknown: 'x' },
        versions: [
          version('lun-red-s', { options: { colour: 'Red', size: 'Small' }, swatch: '#aa0000' }),
          version('LUN-RED-L', {
            options: { colour: 'Red', size: 'Large' },
            swatch: '#aa0000',
            mrpPaise: 60000,
          }),
        ],
        pictures: [picture, { ...picture, alt: 'The large one', sku: 'LUN-RED-L' }],
      }),
    );
    expect(slug).toBe('lunch-box-2-layers');
    const product = await productOf(id);
    expect(product.attributes).toEqual({ capacity: 900, material: 'Steel' });
    expect(product.versions.map((item) => [item.sku, item.onHand, item.mrpPaise])).toEqual([
      ['LUN-RED-S', 5, null],
      ['LUN-RED-L', 5, 60000],
    ]);
    expect(product.pictures.map((item) => [item.alt, item.sku])).toEqual([
      ['A lamp', null],
      ['The large one', 'LUN-RED-L'],
    ]);
    const { rows } = await owner.query(
      `select m.change, m.reason, u.email from stock_movements m join users u on u.id = m.user_id
       join variants v on v.id = m.variant_id where v.product_id = $1`,
      [id],
    );
    expect(rows).toEqual(Array(2).fill({ change: 5, reason: 'received', email: 'owner@example.com' }));
  });

  it('with the same name get different addresses', async () => {
    const slugs = [];
    for (const sku of ['PEN-1', 'PEN-2', 'PEN-3']) {
      slugs.push((await added(make({ name: 'Pen', versions: [version(sku)] }))).slug);
    }
    expect(slugs).toEqual(['pen', 'pen-2', 'pen-3']);
  });

  it('get a free SKU when the owner typed none', async () => {
    const sent = (name: string) =>
      make({
        name,
        versions: [
          version('BOX-RED', { suggested: true, options: { colour: 'Red' } }),
          version(`${name}-BLU`, { options: { colour: 'Blue' } }),
        ],
        pictures: [{ ...picture, sku: 'BOX-RED' }],
      });
    const skus = [];
    for (const name of ['BOX', 'BOX-B']) {
      const product = await productOf((await added(sent(name))).id);
      skus.push(product.versions[0]!.sku);
      expect(product.pictures[0]!.sku).toBe(product.versions[0]!.sku);
    }
    expect(skus).toEqual(['BOX-RED', 'BOX-RED-2']);
  });

  it('keep stock, price history and address through an edit', async () => {
    const { id, slug } = await added(make({ name: 'Flask', versions: [version('FLK-1')] }));
    // Two are sold while the editor is open. The owner adds ten to the five they saw.
    const answer = await change(id, (product) => ({
      name: 'Steel flask',
      versions: [
        {
          ...product.versions[0]!,
          sku: 'FLK-NEW',
          was: 'FLK-1',
          pricePaise: 45000,
          onHandBefore: 5,
          onHand: 15,
        },
      ],
    }));
    expect(await answer.json()).toEqual({ id, slug });
    const product = await productOf(id);
    expect(product.name).toBe('Steel flask');
    expect(product.versions.map((item) => [item.sku, item.onHand])).toEqual([['FLK-NEW', 15]]);
    const { rows } = await owner.query(
      `select h.price_paise from price_history h join variants v on v.id = h.variant_id
       where v.product_id = $1 order by starts_at`,
      [id],
    );
    expect(rows.map((row) => row.price_paise)).toEqual([50000, 45000]);
  });

  it('add to the stock there is, not the stock the editor saw', async () => {
    const { id } = await added(make({ name: 'Mat', versions: [version('MAT-1')] }));
    const seen = await productOf(id);
    await owner.query(
      "update stock set on_hand = 3 where variant_id = (select id from variants where sku = 'MAT-1')",
    );
    const answer = await send(
      `/admin/products/${id}`,
      {
        changedAt: seen.changedAt,
        product: { ...seen, versions: [{ ...seen.versions[0]!, was: 'MAT-1', onHandBefore: 5, onHand: 15 }] },
      },
      { cookie, method: 'PUT' },
    );
    expect(answer.status).toBe(200);
    expect((await productOf(id)).versions[0]!.onHand).toBe(13);
  });

  it('cannot promise away stock that orders hold', async () => {
    const { id } = await added(make({ name: 'Cup', versions: [version('CUP-1')] }));
    await owner.query(
      "update stock set reserved = 4 where variant_id = (select id from variants where sku = 'CUP-1')",
    );
    const answer = await change(id, (product) => ({
      name: 'Changed',
      versions: [{ ...product.versions[0]!, onHandBefore: 5, onHand: 3 }],
    }));
    expect(answer.status).toBe(409);
    expect(Object.keys(await problemsOf(answer))).toEqual(['versions.0.onHand']);
    expect((await productOf(id)).name).toBe('Cup');
  });

  it('switch off a removed version and can bring it back', async () => {
    const { id } = await added(
      make({
        name: 'Rug',
        versions: [
          version('RUG-S', { options: { size: 'S' } }),
          version('RUG-L', { options: { size: 'L' } }),
        ],
      }),
    );
    await change(id, (product) => ({ versions: [{ ...product.versions[0]!, onHandBefore: 5 }] }));
    expect((await productOf(id)).versions.map((item) => item.sku)).toEqual(['RUG-S']);
    await change(id, (product) => ({
      versions: [
        { ...product.versions[0]!, onHandBefore: 5 },
        version('RUG-L', { options: { size: 'L' }, onHand: 3 }),
      ],
    }));
    expect((await productOf(id)).versions.map((item) => [item.sku, item.onHand])).toEqual([
      ['RUG-S', 5],
      ['RUG-L', 3],
    ]);
  });

  it('cannot be overwritten by someone with an old copy', async () => {
    const id = await idOf('portable-speaker');
    const old = await productOf(id);
    expect((await change(id, () => ({ description: 'Newer words.' }))).status).toBe(200);
    const answer = await send(
      `/admin/products/${id}`,
      {
        changedAt: old.changedAt,
        product: { ...old, versions: old.versions.map((item) => ({ ...item, onHandBefore: item.onHand })) },
      },
      { cookie, method: 'PUT' },
    );
    expect(await errorOf(answer)).toBe('changed');
    expect((await productOf(id)).description).toBe('Newer words.');
  });

  it('cannot take a SKU from another product', async () => {
    const answer = await add(make({ name: 'Copy', versions: [version('ktl-1l-grn')] }));
    expect(answer.status).toBe(409);
    expect(Object.keys(await problemsOf(answer))).toEqual(['versions.0.sku']);
    const id = await idOf('table-lamp');
    const renamed = await change(id, (product) => ({
      versions: [{ ...product.versions[0]!, was: 'LMP-TBL-BRK', sku: 'KTL-1L-GRN', onHandBefore: 12 }],
    }));
    expect(renamed.status).toBe(409);
    expect((await owner.query("select 1 from products where name_en = 'Copy'")).rowCount).toBe(0);
    expect((await productOf(id)).versions[0]!.sku).toBe('LMP-TBL-BRK');
  });

  it.each([
    [{ name: ' ' }, ['name']],
    [{ departmentId: 'x' }, ['departmentId']],
    [{ departmentId: '00000000-0000-4000-8000-000000000000' }, ['departmentId']],
    [{ pictures: [] }, ['pictures']],
    [{ description: '' }, ['description']],
    [{ hsnCode: '123' }, ['hsnCode']],
    [{ attributes: { capacity: 'a lot' } }, ['attributes.capacity']],
    [{ attributes: { material: 'Gold' } }, ['attributes.material']],
    [{ versions: [version('A-1', { pricePaise: 0 })] }, ['versions.0.pricePaise']],
    [{ versions: [version('A-1', { mrpPaise: 40000 })] }, ['versions.0.mrpPaise']],
    [{ versions: [version('A 1')] }, ['versions.0.sku']],
    [{ versions: [version('A-1', { onHand: -1 })] }, ['versions.0.onHand']],
    [{ versions: [version('A-1'), version('A-2')] }, ['versions.0.options', 'versions.1.options']],
    [
      { versions: [version('A-1', { options: { size: 'S' } }), version('A-1', { options: { size: 's' } })] },
      ['versions.1.sku', 'versions.1.options'],
    ],
    [
      {
        versions: [
          version('A-1', { options: { size: 'S' } }),
          version('A-2', { options: { colour: 'Red' } }),
        ],
      },
      ['versions.0.options.colour', 'versions.1.options.size'],
    ],
    [{ pictures: [{ source: 'https://bad.example/x.jpg', alt: 'x' }] }, ['pictures.0.source']],
  ])('name the fields that are wrong: %j', async (extra, fields) => {
    const answer = await add(make(extra));
    expect(answer.status).toBe(400);
    expect(Object.keys(await problemsOf(answer))).toEqual(fields);
  });

  it('can wait as a draft without a photo or description', async () => {
    await added(
      make({ name: 'Later', status: 'draft', pictures: [], description: '', versions: [version('LTR-1')] }),
    );
  });

  it('answer “not found” for a wrong id', async () => {
    expect((await read('/admin/products/x', cookie)).status).toBe(404);
    expect((await read('/admin/products/00000000-0000-4000-8000-000000000000', cookie)).status).toBe(404);
  });
});

describe('departments', () => {
  const detail = {
    key: null,
    label: 'Blade length',
    type: 'number',
    unit: 'cm',
    choices: [],
    isFilter: true,
  };

  it('are added, changed, and keep their address', async () => {
    const response = await send(
      '/admin/departments',
      { name: 'Garden tools', details: [detail, { ...detail, unit: null }] },
      { cookie },
    );
    const { id } = (await response.json()) as { id: string };
    const saved = (await departments()).find((item) => item.id === id)!;
    expect(saved.slug).toBe('garden-tools');
    expect(saved.details.map((item) => item.key)).toEqual(['blade_length', 'blade_length_2']);

    const { id: product } = await added(
      make({
        name: 'Shears',
        departmentId: id,
        attributes: { blade_length: 20, blade_length_2: 1 },
        versions: [version('SHR-1')],
      }),
    );
    await send(
      `/admin/departments/${id}`,
      { name: 'Garden', details: [{ ...saved.details[0]!, label: 'Length' }] },
      { cookie, method: 'PUT' },
    );
    const changed = (await departments()).find((item) => item.id === id)!;
    expect([changed.name, changed.slug, changed.products]).toEqual(['Garden', 'garden-tools', 1]);
    expect(changed.details).toEqual([{ ...saved.details[0]!, label: 'Length' }]);
    expect((await productOf(product)).attributes).toEqual({ blade_length: 20 });
  });

  it('refuse a list with one choice', async () => {
    const answer = await send(
      '/admin/departments',
      { name: 'X', details: [{ ...detail, type: 'choice', choices: ['One'] }] },
      { cookie },
    );
    expect(Object.keys(await problemsOf(answer))).toEqual(['details.0.choices']);
  });
});

describe('photos', () => {
  const upload = (content: Uint8Array, env = {}) =>
    send('/admin/photos/laptop', undefined, { cookie, content, env });
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

  it('are kept in the database on the laptop only', async () => {
    const { source } = (await (await upload(jpeg)).json()) as { source: string };
    const photo = await read(source.replace('/api', ''));
    expect(photo.headers.get('content-type')).toBe('image/jpeg');
    expect(new Uint8Array(await photo.arrayBuffer())).toEqual(jpeg);
    expect((await upload(jpeg, { APP_ENV: 'live' })).status).toBe(404);
    expect((await read(source.replace('/api', ''), undefined, { APP_ENV: 'live' })).status).toBe(404);
  });
  it('must be photos, whatever they are called', async () => {
    expect(await errorOf(await upload(new TextEncoder().encode('<script>')))).toBe('photo');
    expect(await errorOf(await upload(new TextEncoder().encode('<svg onload="x">')))).toBe('photo');
  });
  it('go straight to Cloudinary online, with a signature and without the secret', async () => {
    const env = {
      APP_ENV: 'live',
      CLOUDINARY_CLOUD: 'shop',
      CLOUDINARY_KEY: '123',
      CLOUDINARY_SECRET: 'hidden',
    };
    const answer = await send('/admin/photos', {}, { cookie, env });
    const plan = (await answer.json()) as { url: string; fields: Record<string, string> };
    expect(plan.url).toBe('https://api.cloudinary.com/v1_1/shop/image/upload');
    expect(Object.keys(plan.fields).sort()).toEqual([
      'allowed_formats',
      'api_key',
      'public_id',
      'signature',
      'timestamp',
    ]);
    expect(JSON.stringify(plan)).not.toContain('hidden');
    expect(await errorOf(await send('/admin/photos', {}, { cookie, env: { APP_ENV: 'live' } }))).toBe(
      'photosOff',
    );
  });
});

describe('a spreadsheet', () => {
  const rows = (from: number, count: number, extra = {}) =>
    Array.from({ length: count }, (_, n) => ({
      row: from + n,
      cells: {
        sku: `SHEET-${from + n}`,
        name: `Sheet product ${from + Math.floor(n / 2)}`,
        department: 'Travel',
        country: 'India',
        price: String(100 + n),
        stock: '3',
        size: n % 2 ? 'Large' : 'Small',
        'detail:material': 'Steel',
        ...extra,
      },
    }));
  const upload = async (list: unknown, save: boolean) =>
    (await (await send('/admin/import', { rows: list, save }, { cookie })).json()) as ImportAnswer;
  const count = async () =>
    (await owner.query("select count(*)::int as n from variants where sku like 'SHEET-%'")).rows[0]
      .n as number;

  it('is for the owner', async () => {
    expect((await send('/admin/import', { rows: rows(2, 1), save: true })).status).toBe(401);
    expect((await send('/admin/import', { rows: rows(2, 1), save: true }, { cookie: packer })).status).toBe(
      403,
    );
  });

  it('is checked first and changes nothing until it is saved', async () => {
    const list = rows(2, 50);
    const expected = { added: 25, changed: 0, problems: [], leftOut: [] };
    expect(await upload(list, false)).toEqual(expected);
    expect(await count()).toBe(0);
    expect(await upload(list, true)).toEqual(expected);
    expect(await count()).toBe(50);

    const id = (await owner.query("select product_id from variants where sku = 'SHEET-3'")).rows[0]
      .product_id;
    const product = await productOf(id);
    expect(product).toMatchObject({
      name: 'Sheet product 2',
      slug: 'sheet-product-2',
      status: 'draft',
      attributes: { material: 'Steel' },
      versions: [
        { sku: 'SHEET-2', options: { size: 'Small' }, pricePaise: 10000, onHand: 3 },
        { sku: 'SHEET-3', options: { size: 'Large' }, pricePaise: 10100, onHand: 3 },
      ],
    });
  });

  it('can be uploaded again without adding anything twice', async () => {
    expect(await upload(rows(2, 50), true)).toMatchObject({ added: 0, changed: 25 });
    expect(await count()).toBe(50);
    const { rows: moved } = await owner.query(
      `select count(*)::int as n from stock_movements m join variants v on v.id = m.variant_id where sku like 'SHEET-%'`,
    );
    expect(moved[0].n).toBe(50);
  });

  it('with only SKU and Price changes prices and nothing else', async () => {
    const [before] = (await owner.query("select product_id from variants where sku = 'SHEET-2'")).rows;
    const old = await productOf(before.product_id);
    const answer = await upload([{ row: 2, cells: { sku: 'sheet-2', price: '95' } }], true);
    expect(answer).toEqual({ added: 0, changed: 1, problems: [], leftOut: [] });
    const now = await productOf(before.product_id);
    expect({ ...now, changedAt: '' }).toEqual({
      ...old,
      changedAt: '',
      versions: [{ ...old.versions[0]!, pricePaise: 9500 }, old.versions[1]],
    });
  });

  it('saves the right products and names the rows that are wrong', async () => {
    const list = rows(100, 4);
    list[3]!.cells.price = 'ask us';
    const answer = await upload(list, true);
    expect(answer).toMatchObject({
      added: 1,
      problems: [{ row: 103, column: 'Price' }],
      leftOut: [102, 103],
    });
    expect(await count()).toBe(52);
  });

  it('cannot be too long or empty', async () => {
    expect((await send('/admin/import', { rows: rows(2, 151), save: false }, { cookie })).status).toBe(400);
    expect((await send('/admin/import', { rows: [], save: false }, { cookie })).status).toBe(400);
  });
});
