import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { emptyDraft, emptyVersion, suggestSku } from '../../src/components/admin/product-draft.ts';
import { staffAccess, type Viewer } from '../../src/auth/viewer.ts';
import { cleanPincode, findDelivery, lowestCharge, type Zone } from '../../src/domain/delivery.ts';
import { safeNext } from '../../src/domain/links.ts';
import { formatRupees, readRupees } from '../../src/domain/money.ts';
import { optionGroups, optionText, pickVersion } from '../../src/domain/options.ts';
import { pictureSizes, pictureUrl } from '../../src/domain/pictures.ts';
import { pageKey } from '../../src/domain/page-key.ts';
import { mayShowGst, priceWithDelivery } from '../../src/domain/price.ts';
import { lowestPrice, priceChart, type PricePeriod } from '../../src/domain/price-history.ts';
import { toSlug } from '../../src/domain/product-input.ts';
import { activeFilters, readShopQuery, searchWords, type Detail } from '../../src/domain/shop.ts';
import { stockState } from '../../src/domain/stock.ts';
import { stockText } from '../../src/domain/stock-text.ts';
import { t } from '../../src/i18n/index.ts';
import { planUpload, privatePhotoUrl, signFields } from '../../src/services/photos.ts';
import type { Settings } from '../../src/settings.ts';
import { packingPhoto } from '../../src/domain/packing.ts';

describe('money', () => {
  it.each([
    [129900, '₹1,299'],
    [10000000, '₹1,00,000'],
    [1234567800, '₹1,23,45,678'],
    [4950, '₹49.50'],
    [5, '₹0.05'],
    [0, '₹0'],
  ])('writes %i paise as %s', (paise, text) => expect(formatRupees(paise)).toBe(text));

  it('refuses part of a paisa', () => expect(() => formatRupees(10.5)).toThrow());

  it.each([
    ['1299', 129900],
    ['1,299.5', 129950],
    [' ₹ 1,00,000 ', 10000000],
    ['0.05', 5],
    ['', null],
    ['abc', null],
    ['-5', null],
    ['1.999', null],
    ['1e3', null],
  ])('reads “%s” as %s paise', (text, paise) => expect(readRupees(text)).toBe(paise));

  it('adds delivery to the price', () => expect(priceWithDelivery(129900, 4900)).toBe(134800));

  it.each([
    [null, false],
    ['', false],
    ['  ', false],
    ['29ABCDE1234F1Z5', true],
  ])('mentions GST only with a GST number: %s', (gstin, shown) => expect(mayShowGst(gstin)).toBe(shown));
});

describe('delivery', () => {
  const zone = (chargePaise: number, ...prefixes: string[]): Zone => ({
    prefixes,
    chargePaise,
    daysMin: 2,
    daysMax: 3,
    cashAllowed: true,
    isActive: true,
  });
  const zones = [zone(6900, '57', '58', '59'), zone(4900, '56'), zone(2900, '5601'), zone(9900, '560100')];

  it.each(['', '56001', '5600011', '056001', 'abcdef', '56000a', '-60001', '५६०००१'])(
    'refuses "%s"',
    (input) => expect(cleanPincode(input)).toBeNull(),
  );
  it('forgives spaces', () => expect(cleanPincode(' 560 001 ')).toBe('560001'));

  it.each([
    ['560001', 4900],
    ['570001', 6900],
    ['560199', 2900],
    ['560100', 9900],
  ])('charges %s by its closest zone', (pincode, charge) =>
    expect(findDelivery(pincode, zones)).toMatchObject({
      status: 'served',
      pincode,
      zone: { chargePaise: charge },
    }),
  );

  it('says when a place is not served', () =>
    expect(findDelivery('110001', zones)).toEqual({ status: 'not_served', pincode: '110001' }));
  it('says when the pincode is wrong', () =>
    expect(findDelivery('12', zones)).toEqual({ status: 'invalid' }));
  it('finds the lowest charge', () => {
    expect(lowestCharge(zones)).toBe(2900);
    expect(lowestCharge([])).toBeNull();
  });
});

describe('stock', () => {
  it.each([
    [-1, 'Sold out'],
    [0, 'Sold out'],
    [1, 'Only 1 left'],
    [5, 'Only 5 left'],
    [6, 'In stock'],
  ])('%i available reads "%s"', (available, text) => expect(stockText(stockState(available, 5))).toBe(text));
});

describe('links after sign-in', () => {
  it.each(['/account', '/p/table-lamp?v=LMP', '/admin'])('allows %s', (path) =>
    expect(safeNext(path)).toBe(path),
  );
  it.each([
    null,
    '',
    'https://bad.example',
    '//bad.example',
    '/\\bad.example',
    'javascript:alert(1)',
    '/\t/bad.example',
    '/\n/bad.example',
  ])('refuses %j', (path) => expect(safeNext(path)).toBe('/account'));
});

describe('staff access', () => {
  const now = new Date('2026-12-31T12:00:00Z');
  const viewer = (role: Viewer['role'], hoursAgo: number): Viewer => ({
    id: '1',
    email: 'someone@example.com',
    role,
    signedInAt: new Date(now.getTime() - hoursAgo * 3_600_000),
  });
  it('sends a visitor to sign in', () => expect(staffAccess(null, now)).toBe('sign_in'));
  it('refuses a customer', () => expect(staffAccess(viewer(null, 0), now)).toBe('not_staff'));
  it('allows staff for 12 hours', () => {
    expect(staffAccess(viewer('owner', 11.9), now)).toBe('allowed');
    expect(staffAccess(viewer('owner', 12), now)).toBe('sign_in_again');
  });
});

describe('wording', () => {
  it('fills in values and leaves unknown ones visible', () => {
    expect(t('product.few', { left: 0 })).toBe('Only 0 left');
    expect(t('product.few')).toBe('Only {left} left');
  });
});

describe('pages kept for a minute', () => {
  const site = 'https://zuno.example';
  const key = (path: string, method = 'GET') => pageKey(method, site + path, 'r1');

  it.each([
    '/account',
    '/admin',
    '/login',
    '/api/admin/stock',
    '/dev/emails',
    '/p/',
    '/p/a/b',
    '/api/login/code',
  ])('never keeps %s', (path) => expect(key(path)).toBeNull());
  it('keeps only pages that were read, not sent', () => {
    expect(key('/', 'POST')).toBeNull();
    expect(key('/', 'HEAD')).toBeNull();
  });
  it('shares one copy however the visitor arrived', () => {
    expect(key('/p/table-lamp?utm_source=ad&x=1')).toBe(key('/p/table-lamp'));
    expect(key('/?v=BTL-1L-MOS')).toBe(key('/'));
    expect(key('/p/bottle?v=<script>')).toBe(key('/p/bottle'));
  });
  it('shares a shop page however its address is written', () => {
    expect(key('/shop?sort=newest&min=10&gclid=1')).toBe(key('/shop?min=10&q=&sort=newest'));
    expect(key('/shop?q=lamp')).not.toBe(key('/shop?q=mug'));
    expect(key('/shop/kitchen')).not.toBe(key('/shop'));
    expect(key(`/shop?q=${'x'.repeat(500)}`)).toBeNull();
    expect(key('/shop/kitchen/more')).toBeNull();
  });
  it('separates versions, products and releases', () => {
    const keys = [key('/'), key('/p/a'), key('/p/b'), key('/p/a?v=X-1'), pageKey('GET', site + '/p/a', 'r2')];
    expect(new Set(keys).size).toBe(5);
  });
});

describe('shop address', () => {
  const details: Detail[] = [
    { key: 'power', label: 'Power', type: 'choice', unit: null, choices: ['Gas', 'Electric'] },
    { key: 'height', label: 'Height', type: 'number', unit: 'cm', choices: null },
    { key: 'dimmer', label: 'Dimmer', type: 'yes_no', unit: null, choices: null },
  ];
  const read = (address: string) => readShopQuery(new URLSearchParams(address), details);
  const nothing = {
    search: '',
    sort: 'newest',
    page: 1,
    minPaise: null,
    maxPaise: null,
    inStock: false,
    origins: [],
    colours: [],
    details: [],
  };

  it('reads every filter', () =>
    expect(
      read(
        'q=+table++lamp&sort=price_low&page=2&min=99.50&max=500&stock=1&from=India&colour=Red&colour=Red&colour=Blue' +
          '&d.power=Gas&d.height.min=10&d.dimmer=1',
      ),
    ).toEqual({
      search: 'table lamp',
      sort: 'price_low',
      page: 2,
      minPaise: 9950,
      maxPaise: 50000,
      inStock: true,
      origins: ['India'],
      colours: ['Red', 'Blue'],
      details: [
        { key: 'power', type: 'choice', anyOf: ['Gas'] },
        { key: 'height', type: 'number', min: 10, max: null },
        { key: 'dimmer', type: 'yes_no' },
      ],
    }));
  it.each([
    '',
    'min=&max=abc&page=-4&sort=worst&d.power=Coal&d.height.min=-1&d.other=1&stock=yes',
    'sort=best',
  ])('ignores what it does not know: %s', (address) => expect(read(address)).toEqual(nothing));
  it('puts the best match first in a search', () => expect(read('q=lamp').sort).toBe('best'));
  it('searches by useful words', () => {
    expect(searchWords('A lamp for the Table, table!')).toEqual(['lamp', 'table']);
    expect(searchWords('to the')).toEqual(['to', 'the']);
    expect(searchWords('रसोई btl-1l')).toEqual(['रसोई', 'btl-1l']);
    expect(searchWords('%_()')).toEqual([]);
  });
  it('can remove each filter by itself', () => {
    const list = activeFilters(
      new URLSearchParams('q=x&page=3&colour=Red&colour=Blue&d.height.max=50'),
      details,
      {
        from: String,
        upTo: String,
        madeIn: String,
        inStock: '',
        least: 'from',
        most: 'up to',
      },
    );
    expect(list).toEqual([
      { text: 'Red', without: 'q=x&colour=Blue&d.height.max=50' },
      { text: 'Blue', without: 'q=x&colour=Red&d.height.max=50' },
      { text: 'Height: up to 50 cm', without: 'q=x&colour=Red&colour=Blue' },
    ]);
  });
});

describe('options', () => {
  const make = (sku: string, colour: string, size: string) => ({
    sku,
    options: { colour, size },
    swatch: '#111111',
  });
  const versions = [
    make('red-s', 'Red', 'S'),
    make('red-l', 'Red', 'L'),
    make('blue-s', 'Blue', 'S'),
    make('green-m', 'Green', 'M'),
  ];
  const pick = (from: number, name: 'colour' | 'size', value: string) =>
    pickVersion(versions, versions[from]!, name, value).sku;

  it('offers each value once and leaves out what never differs', () => {
    expect(
      optionGroups(versions).map((group) => [group.name, group.values.map((item) => item.value)]),
    ).toEqual([
      ['colour', ['Red', 'Blue', 'Green']],
      ['size', ['S', 'L', 'M']],
    ]);
    expect(optionGroups([versions[0]!, versions[1]!]).map((group) => group.name)).toEqual(['size']);
    expect(optionGroups([versions[0]!])).toEqual([]);
  });
  it('keeps the other choice when that pair is made', () => {
    expect(pick(0, 'size', 'L')).toBe('red-l');
    expect(pick(0, 'colour', 'Blue')).toBe('blue-s');
  });
  it('moves to the closest version when it is not', () => {
    expect(pick(1, 'colour', 'Blue')).toBe('blue-s');
    expect(pick(0, 'size', 'M')).toBe('green-m');
    expect(pick(0, 'size', 'XXL')).toBe('red-s');
  });
  it('writes a version in words', () => {
    expect(optionText({ size: 'L', colour: 'Red' })).toBe('Red, L');
    expect(optionText({})).toBe('');
  });
});

describe('price history', () => {
  const now = Date.UTC(2026, 11, 31);
  const ago = (days: number) => now - days * 86_400_000;
  const periods = (...list: [days: number, price: number][]): PricePeriod[] =>
    list.map(([days, pricePaise], index) => ({
      pricePaise,
      from: ago(days),
      to: list[index + 1] ? ago(list[index + 1]![0]) : null,
    }));

  it('finds the lowest price of the last 30 days', () => {
    expect(lowestPrice(periods([140, 100], [62, 50], [40, 90], [10, 95]), now)).toBe(90);
    // This price ended 29 days ago, so it still counts. One that ended 31 days ago does not.
    expect(lowestPrice(periods([60, 50], [29, 90]), now)).toBe(50);
    expect(lowestPrice(periods([60, 50], [31, 90]), now)).toBe(90);
    expect(lowestPrice([], now)).toBeNull();
  });
  it('draws a step for each change', () => {
    const chart = priceChart(periods([140, 200], [45, 100], [9, 150]), now)!;
    expect(chart.steps.map((step) => [step.at, step.pricePaise])).toEqual([
      [0, 200],
      [50, 100],
      [90, 150],
    ]);
    expect(chart.line).toBe('M0 12H50V88H90V50H100');
    expect(chart.marks).toEqual([
      { pricePaise: 200, top: 12 },
      { pricePaise: 100, top: 88 },
    ]);
  });
  it('starts part-way for a new product', () =>
    expect(priceChart(periods([45, 100], [9, 150]), now)!.steps[0]!.at).toBe(50));
  it('has nothing to draw when the price did not change', () => {
    expect(priceChart(periods([140, 200]), now)).toBeNull();
    expect(priceChart(periods([140, 100], [100, 200]), now)).toBeNull();
    expect(priceChart(periods([80, 200], [40, 200]), now)).toBeNull();
  });
});

describe('photos', () => {
  it('are signed the way Cloudinary checks them', async () => {
    const text = 'public_id=a&timestamp=1315060510abcd';
    const expected = createHash('sha256').update(text).digest('hex');
    expect(await signFields({ timestamp: '1315060510', public_id: 'a' }, 'abcd')).toBe(expected);
  });
  it('of a packed order go to Cloudinary as private ones, and open for ten minutes', async () => {
    const settings = {
      APP_ENV: 'test',
      CLOUDINARY_CLOUD: 'shop',
      CLOUDINARY_KEY: 'key',
      CLOUDINARY_SECRET: 'abcd',
    } as unknown as Settings;
    const plan = await planUpload(settings, '/laptop', { folder: 'packing', now: 1_000_000 });
    const { signature, api_key: _, ...signed } = plan!.fields!;
    expect(signed).toMatchObject({ type: 'authenticated', timestamp: '1000' });
    expect(signed['public_id']).toMatch(packingPhoto);
    expect(signature).toBe(await signFields(signed, 'abcd'));
    expect((await planUpload(settings, '/laptop'))!.fields).not.toHaveProperty('type');

    const url = new URL((await privatePhotoUrl(settings, 'zuno/packing/a', 1_000_000))!);
    expect(url.origin + url.pathname).toBe('https://api.cloudinary.com/v1_1/shop/image/download');
    const { signature: given, api_key, ...fields } = Object.fromEntries(url.searchParams);
    expect(fields).toEqual({
      expires_at: '1600',
      format: 'jpg',
      public_id: 'zuno/packing/a',
      timestamp: '1000',
      type: 'authenticated',
    });
    expect(api_key).toBe('key');
    expect(given).toBe(await signFields(fields, 'abcd'));
    expect(url.href).not.toContain('abcd');
  });
  it('come from our own files or from Cloudinary in a few sizes', () => {
    expect(pictureUrl('/samples/lamp.webp', 800, undefined)).toBe('/samples/lamp.webp');
    expect(pictureSizes('/samples/lamp.webp', '50vw', undefined)).toEqual({ src: '/samples/lamp.webp' });
    expect(pictureUrl('zuno/a', 800, 'shop')).toBe(
      'https://res.cloudinary.com/shop/image/upload/f_auto,q_auto,c_limit,w_800/zuno/a',
    );
    const { srcset, sizes } = pictureSizes('zuno/a', '50vw', 'shop');
    expect(srcset).toMatch(/w_400\/zuno\/a 400w, .* 1600w$/);
    expect(sizes).toBe('50vw');
  });
});

describe('names for new products', () => {
  it.each([
    ['Steel bottle, 1 litre', 'steel-bottle-1-litre'],
    ['  Café -- Crème!  ', 'cafe-creme'],
    ['रसोई', 'product'],
    ['x'.repeat(200), 'x'.repeat(80)],
  ])('makes an address from “%s”', (name, slug) => expect(toSlug(name)).toBe(slug));

  it('suggests a different SKU for each version', () => {
    const versions = ['Blue', 'Blush', 'Red'].map((colour) => ({
      ...emptyVersion(),
      options: { colour },
    }));
    const name = 'Steel bottle, 1 litre';
    const draft = { ...emptyDraft(), name, differ: ['colour' as const], versions };
    expect(versions.map((version) => suggestSku(draft, version))).toEqual([
      'STE-BOT-BLU',
      'STE-BOT-BLU-2',
      'STE-BOT-RED',
    ]);
    expect(suggestSku({ ...emptyDraft(), name: 'रसोई' }, emptyVersion())).toBe('ITEM');
  });
});
