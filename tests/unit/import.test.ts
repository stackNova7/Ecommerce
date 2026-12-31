import { describe, expect, it } from 'vitest';
import { readCsv, writeCsv } from '../../src/domain/csv.ts';
import {
  columns,
  readRows,
  readSheetRows,
  repeatedSkus,
  sampleSheet,
  toBatches,
  type Known,
  type SheetRow,
} from '../../src/domain/import.ts';

describe('separated files', () => {
  it.each([
    [
      'a,b\r\n1,2\r\n',
      [
        ['a', 'b'],
        ['1', '2'],
      ],
    ],
    [
      'a;b\n"1;5";2',
      [
        ['a', 'b'],
        ['1;5', '2'],
      ],
    ],
    [
      'a\tb\r1\t2',
      [
        ['a', 'b'],
        ['1', '2'],
      ],
    ],
    ['"a ""big"" one","two\nlines",', [['a "big" one', 'two\nlines', '']]],
    ['5" pipe,x', [['5" pipe', 'x']]],
    ['', []],
  ])('reads %j', (text, rows) => expect(readCsv(text)).toEqual(rows));

  it('come back the same after writing', () => {
    const rows = [
      ['a,b', 'say "hi"'],
      ['line\nbreak', ' हिन्दी '],
    ];
    expect(readCsv(writeCsv(rows))).toEqual(rows);
  });
});

const row = (number: number, cells: Record<string, string>): SheetRow => ({ row: number, cells });

describe('the rows of a sheet', () => {
  it('are found by the titles of the columns, in any order and spelling', () => {
    const sheet = readSheetRows([
      [''],
      ['PRICE (₹)', 'sku', 'Color', 'Detail: Power (W)', 'Shelf', ''],
      ['10', ' A-1 ', 'Red', '40', 'B2', 'x'],
      ['', '', '', '', '', ''],
      ['20', 'A-2'],
    ]);
    expect(sheet).toEqual({
      fault: null,
      unknown: ['Shelf'],
      rows: [
        row(3, { price: '10', sku: 'A-1', colour: 'Red', 'detail:power': '40' }),
        row(5, { price: '20', sku: 'A-2' }),
      ],
    });
  });

  it.each([
    [[], 'This file has no product rows.'],
    [[['SKU', 'Price']], 'This file has no product rows.'],
    [[['Name'], ['x']], 'The first row needs a column called SKU.'],
    [
      [
        ['SKU', 'Price', 'price (Rs)'],
        ['x', '1', '2'],
      ],
      'The column price (Rs) is there twice.',
    ],
    [[['SKU'], ...Array(5001).fill(['x'])], 'Use at most 5000 rows in one file.'],
  ])('say why a file cannot be used', (cells, fault) => {
    expect(readSheetRows(cells as string[][]).fault).toBe(fault);
  });

  it('are sent in parts that keep a product together', () => {
    const rows = Array.from({ length: 200 }, (_, n) =>
      // The versions of a product are far apart in the file.
      row(n + 2, { sku: `S-${n}`, name: `Product ${n % 70}` }),
    );
    const parts = toBatches(rows);
    expect(parts.flat()).toHaveLength(200);
    expect(parts.every((part) => part.length <= 50)).toBe(true);
    for (let n = 0; n < 70; n++) {
      const holding = parts.filter((part) => part.some((item) => item.cells['name'] === `Product ${n}`));
      expect(holding).toHaveLength(1);
    }
  });

  it('may use a SKU once', () => {
    const problems = repeatedSkus([row(2, { sku: 'a-1' }), row(3, { sku: 'B' }), row(4, { sku: 'A-1' })]);
    expect(problems).toEqual([{ row: 4, column: 'SKU', message: 'Row 2 has the same SKU.' }]);
  });
});

const travel = {
  id: '11111111-1111-4111-8111-111111111111',
  slug: 'travel',
  name: 'Travel',
  nameHi: 'यात्रा',
  position: 1,
  products: 1,
  details: [
    { key: 'capacity', label: 'Capacity', type: 'number' as const, unit: 'ml', choices: [], isFilter: true },
    {
      key: 'material',
      label: 'Material',
      type: 'choice' as const,
      unit: null,
      choices: ['Steel', 'Glass'],
      isFilter: true,
    },
    {
      key: 'washable',
      label: 'Dishwasher safe',
      type: 'yes_no' as const,
      unit: null,
      choices: [],
      isFilter: true,
    },
  ],
};
const flask = {
  id: '22222222-2222-4222-8222-222222222222',
  slug: 'flask',
  name: 'Flask',
  nameHi: null,
  departmentId: travel.id,
  description: 'Keeps tea hot.',
  descriptionHi: null,
  countryOfOrigin: 'India',
  hsnCode: null,
  isReturnable: true,
  status: 'live' as const,
  attributes: { material: 'Steel' },
  versions: ['Red', 'Blue'].map((colour, index) => ({
    sku: `FLK-${index + 1}`,
    options: { colour },
    swatch: '#112233',
    pricePaise: 90000,
    mrpPaise: 100000,
    weightGrams: 300,
    onHand: 8,
    reserved: 3,
  })),
  pictures: [{ source: '/samples/lamp.webp', alt: 'A flask', sku: null }],
  changedAt: '',
};
const known: Known = {
  departments: [travel],
  products: [flask],
  skus: flask.versions.map(({ sku, onHand, reserved }) => ({ sku, onHand, reserved, productId: flask.id })),
};
const cup = { name: 'Cup', department: 'travel', country: 'India', price: '1,299.50' };

describe('products in a sheet', () => {
  it('are new drafts with their versions and details', () => {
    const { products, problems } = readRows(
      [
        row(2, {
          ...cup,
          sku: 'cup-s',
          size: 'S',
          stock: '4',
          'detail:material': 'glass',
          'detail:capacity': '1,200',
        }),
        row(3, { ...cup, sku: 'cup-l', size: 'L', 'detail:dishwashersafe': 'yes' }),
      ],
      known,
    );
    expect(problems).toEqual([]);
    expect(products).toHaveLength(1);
    const { input, existing } = products[0]!;
    expect(existing).toBeNull();
    expect(input).toMatchObject({
      name: 'Cup',
      departmentId: travel.id,
      status: 'draft',
      isReturnable: true,
      attributes: { material: 'Glass', capacity: 1200, washable: true },
      versions: [
        { sku: 'CUP-S', options: { size: 'S' }, pricePaise: 129950, onHand: 4, onHandBefore: 0 },
        { sku: 'CUP-L', options: { size: 'L' }, pricePaise: 129950, onHand: 0, onHandBefore: 0 },
      ],
    });
  });

  it('keep everything a cell does not mention', () => {
    // Two rows without a name are two versions of the same product.
    const { products, problems } = readRows(
      [row(2, { sku: 'flk-2', price: '800' }), row(3, { sku: 'FLK-1', stock: '20' })],
      known,
    );
    expect(problems).toEqual([]);
    expect(products).toHaveLength(1);
    expect(products[0]!.skus).toEqual(['FLK-2', 'FLK-1']);
    const { versions, ...rest } = products[0]!.input;
    expect(rest).toMatchObject({ name: 'Flask', status: 'live', attributes: { material: 'Steel' } });
    expect(versions.map((item) => [item.pricePaise, item.mrpPaise, item.onHandBefore, item.onHand])).toEqual([
      [90000, 100000, 8, 20],
      [80000, 100000, 8, 8],
    ]);
  });

  it.each<[Record<string, string>, string, string]>([
    [{ sku: '' }, 'SKU', 'Please fill this in.'],
    [{ sku: 'a b' }, 'SKU', 'Use letters, numbers and dashes, such as BTL-1L-BLU.'],
    [{ price: '' }, 'Price', 'Please fill this in.'],
    [{ price: 'free' }, 'Price', 'Enter a price in rupees, such as 1299 or 1299.50.'],
    [{ mrp: '100' }, 'MRP', 'The MRP cannot be lower than the price.'],
    [{ stock: 'many' }, 'Stock', 'Enter a whole number, such as 12.'],
    [{ stock: '1.5' }, 'Stock', 'Enter a whole number, such as 12.'],
    [{ name: '' }, 'Name', 'Please fill this in.'],
    [{ department: 'Cars' }, 'Department', 'There is no department called Cars. Add it first.'],
    [{ department: '' }, 'Department', 'Please fill this in.'],
    [{ country: '' }, 'Country of origin', 'Please fill this in.'],
    [{ hsn: '12' }, 'HSN code', 'An HSN code has 4, 6 or 8 digits.'],
    [{ status: 'Sold' }, 'Status', 'Write On sale, Draft or Archived.'],
    [{ status: 'On sale', description: 'x' }, 'Status', 'Add a photo before putting this on sale.'],
    [{ returnable: 'maybe' }, 'Returnable', 'Write Yes or No.'],
    [{ 'detail:capacity': 'big' }, 'Detail: Capacity', 'Enter a number.'],
    [{ 'detail:material': 'Gold' }, 'Detail: Material', 'Choose one from the list.'],
    [{ 'detail:height': '3' }, 'Detail: height', 'Travel has no such detail.'],
  ])('with %j name the cell to change', (change, column, message) => {
    const { products, problems, leftOut } = readRows([row(7, { ...cup, sku: 'CUP-1', ...change })], known);
    expect(problems).toEqual([{ row: 7, column, message }]);
    expect(products).toEqual([]);
    expect(leftOut).toEqual([7]);
  });

  it('are left out whole when one row is wrong, and the others go on', () => {
    const { products, problems, leftOut } = readRows(
      [
        row(2, { ...cup, sku: 'CUP-S', size: 'S' }),
        row(3, { ...cup, sku: 'CUP-L', size: 'L', price: '-1' }),
        row(4, { ...cup, name: 'Mug', sku: 'MUG-1' }),
      ],
      known,
    );
    expect(problems.map((problem) => [problem.row, problem.column])).toEqual([[3, 'Price']]);
    expect(leftOut).toEqual([2, 3]);
    expect(products.map((product) => product.input.name)).toEqual(['Mug']);
  });

  it('cannot contradict themselves or take from each other', () => {
    const found = (rows: SheetRow[]) =>
      readRows(rows, known).problems.map((problem) => [problem.row, problem.column, problem.message]);
    expect(
      found([
        row(2, { ...cup, sku: 'CUP-S', size: 'S' }),
        row(3, { ...cup, sku: 'CUP-L', size: 'L', country: 'China' }),
      ]),
    ).toEqual([[3, 'Country of origin', 'Row 2 says something else for the same product.']]);
    expect(
      found([row(2, { ...cup, sku: 'CUP-1', size: 'S' }), row(3, { ...cup, sku: 'CUP-2', size: 's' })]),
    ).toEqual([[3, 'Colour, Size, Capacity, Pack or Style', 'Another version has the same choices.']]);
    expect(found([row(2, { sku: 'FLK-1', stock: '2' })])).toEqual([
      [2, 'Stock', 'Some of these are already promised to orders. Stock cannot go below that.'],
    ]);
    const other = { ...flask, id: '33333333-3333-4333-8333-333333333333', name: 'Jar' };
    const both: Known = {
      ...known,
      products: [flask, other],
      skus: [...known.skus, { sku: 'JAR-1', productId: other.id, onHand: 0, reserved: 0 }],
    };
    const mixed = [row(2, { name: 'Flask', sku: 'FLK-1' }), row(3, { name: 'Flask', sku: 'JAR-1' })];
    expect(readRows(mixed, both).problems).toMatchObject([{ row: 3, column: 'SKU' }]);
  });

  it('can be renamed by their SKU', () => {
    const { products } = readRows([row(2, { sku: 'FLK-1', name: 'Tea flask' })], known);
    expect(products[0]!.input.name).toBe('Tea flask');
    expect(products[0]!.existing!.id).toBe(flask.id);
  });

  it('start from a sample file that is itself correct', () => {
    const cells = sampleSheet([travel]);
    expect(cells[0]).toHaveLength(columns.length + 3);
    const sheet = readSheetRows(readCsv(writeCsv(cells)));
    expect(sheet).toMatchObject({ unknown: [], fault: null });
    expect(readRows(sheet.rows, known)).toMatchObject({ problems: [], products: [{}] });
  });
});
