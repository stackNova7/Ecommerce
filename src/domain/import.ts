import type { EditorDepartment, EditorProduct } from '../db/queries/products.ts';
import { t, type TextKey } from '../i18n/index.ts';
import { readRupees } from './money.ts';
import { optionNames, type OptionName } from './options.ts';
import { checkDetails, ProductInput, Sku } from './product-input.ts';

// A spreadsheet has one row for each version. Rows with the same name and department are one
// product. An empty cell keeps what the product already has, so a sheet with only SKU and Price
// changes prices and nothing else.

export const columns = [
  'sku',
  'name',
  'department',
  'price',
  'mrp',
  'stock',
  ...optionNames,
  'description',
  'country',
  'hsn',
  'returnable',
  'status',
  'weight',
  'nameHi',
  'descriptionHi',
] as const;
export type Column = (typeof columns)[number];
export const columnTitle = (column: Column) => t(`column.${column}`);

/** One row as text. Details of a department have the key "detail:" and their name. */
export type SheetRow = { row: number; cells: Record<string, string> };
export type RowProblem = { row: number; column: string; message: string };

/** Fewer rows than this are sent together, unless one product has more. */
export const batchSize = 50;
export const largestBatch = 150;
export const mostRows = 5000;

/** "Weight (g)" and "weight" are the same column. */
const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/\(.*?\)/g, '')
    .replace(/[^\p{L}\p{M}\p{N}]/gu, '');
const titles = new Map<string, string>([
  ...columns.map((column): [string, string] => [plain(columnTitle(column)), column]),
  ['color', 'colour'],
]);

/** Works out which column holds what. */
export function readHeader(cells: string[]) {
  const unknown: string[] = [];
  const twice: string[] = [];
  const keys = cells.map((cell) => {
    if (!cell.trim()) return null;
    const detail = /^\s*detail\s*:(.+)$/i.exec(cell);
    const key = detail ? `detail:${plain(detail[1]!)}` : titles.get(plain(cell));
    if (!key) unknown.push(cell.trim());
    return key ?? null;
  });
  keys.forEach((key, index) => {
    if (key && keys.indexOf(key) !== index) twice.push(cells[index]!.trim());
  });
  return { keys, unknown, twice };
}

export type Sheet = {
  rows: SheetRow[];
  /** Columns that are not used, so the owner can see a spelling mistake in a title. */
  unknown: string[];
  /** Why the file cannot be used at all. */
  fault: string | null;
};

/** Turns the cells of a file into rows. Row numbers are the ones the spreadsheet program shows. */
export function readSheetRows(cells: string[][]): Sheet {
  const first = cells.findIndex((row) => row.some((cell) => cell.trim()));
  if (first < 0) return { rows: [], unknown: [], fault: t('import.empty') };
  const { keys, unknown, twice } = readHeader(cells[first]!);
  const rows = cells.slice(first + 1).flatMap((row, index): SheetRow[] => {
    const filled = keys.flatMap((key, place): [string, string][] => {
      const cell = row[place]?.trim();
      return key && cell ? [[key, cell]] : [];
    });
    return filled.length ? [{ row: first + index + 2, cells: Object.fromEntries(filled) }] : [];
  });
  let fault: string | null = null;
  if (!keys.includes('sku')) fault = t('import.noSku');
  else if (twice.length) fault = t('import.twice', { column: twice[0]! });
  else if (!rows.length) fault = t('import.empty');
  else if (rows.length > mostRows) fault = t('import.tooMany', { count: mostRows });
  return { rows, unknown, fault };
}

/** The rows of one product. A row without a name stands for the product that has its SKU. */
function groupRows(rows: SheetRow[], skus: KnownSku[] = []): SheetRow[][] {
  const owner = new Map(skus.map((item) => [item.sku, item.productId]));
  const ownerOf = (row: SheetRow) => owner.get(row.cells['sku']?.toUpperCase() ?? '');
  const nameOf = (row: SheetRow) => row.cells['name']?.toLowerCase();
  const named = new Map<string, string>();
  for (const row of rows) {
    const [name, id] = [nameOf(row), ownerOf(row)];
    if (name && id && !named.has(name)) named.set(name, id);
  }
  const groups = new Map<string, SheetRow[]>();
  for (const row of rows) {
    const name = nameOf(row);
    const key = name ? (named.get(name) ?? `name ${name}`) : (ownerOf(row) ?? `row ${row.row}`);
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups.values()];
}

/** Splits a file into parts small enough to send, and never splits a product. */
export function toBatches(rows: SheetRow[]): SheetRow[][] {
  const batches: SheetRow[][] = [];
  for (const group of groupRows(rows)) {
    const last = batches.at(-1);
    if (last && last.length + group.length <= batchSize) last.push(...group);
    else batches.push([...group]);
  }
  return batches;
}

/** The same SKU in two rows. Only the whole file can show this. */
export function repeatedSkus(rows: SheetRow[]): RowProblem[] {
  const seen = new Map<string, number>();
  return rows.flatMap(({ row, cells }): RowProblem[] => {
    const sku = cells['sku']?.toUpperCase();
    if (!sku) return [];
    const before = seen.get(sku);
    if (before === undefined) seen.set(sku, row);
    else return [{ row, column: columnTitle('sku'), message: t('import.skuTwice', { row: before }) }];
    return [];
  });
}

/** All rows of the products that have a problem, because half a product is worse than none. */
const wholeProducts = (groups: SheetRow[][], problems: RowProblem[]): number[] => {
  const bad = new Set(problems.map((problem) => problem.row));
  return groups
    .filter((group) => group.some(({ row }) => bad.has(row)))
    .flatMap((group) => group.map(({ row }) => row));
};
export const rowsToHold = (rows: SheetRow[], problems: RowProblem[]) =>
  wholeProducts(groupRows(rows), problems);

export type KnownSku = { sku: string; productId: string; onHand: number; reserved: number };
export type Known = { departments: EditorDepartment[]; products: EditorProduct[]; skus: KnownSku[] };

export type ReadProduct = {
  existing: EditorProduct | null;
  input: ProductInput;
  /** The SKUs that have a row. Other versions of the product stay as they are. */
  skus: string[];
};

type Draft = Record<string, unknown> & {
  attributes: Record<string, unknown>;
  versions: (Record<string, unknown> & { sku: string; options: Record<string, string> })[];
};

export type ReadRows = {
  products: ReadProduct[];
  problems: RowProblem[];
  /** Every row of a product with a problem. None of them is saved. */
  leftOut: number[];
};

/** Checks rows against the shop and turns them into products to save. Nothing is saved here. */
export function readRows(rows: SheetRow[], known: Known): ReadRows {
  const groups = groupRows(rows, known.skus);
  const read = groups.map((group) => readGroup(group, known));
  const problems = [...repeatedSkus(rows), ...read.flatMap((item) => item.problems)];
  const leftOut = wholeProducts(groups, problems);
  const products = read.flatMap(({ product }, index) =>
    product && !leftOut.includes(groups[index]![0]!.row) ? [product] : [],
  );
  return { products, problems, leftOut };
}

const statuses = {
  live: 'admin.status.live',
  draft: 'admin.status.draft',
  archived: 'admin.status.archived',
};

function readGroup(rows: SheetRow[], known: Known) {
  const problems: RowProblem[] = [];
  const blame = (row: SheetRow, column: string, message: string) => {
    if (!problems.some((problem) => problem.row === row.row && problem.column === column)) {
      problems.push({ row: row.row, column, message });
    }
  };
  const blameColumn = (row: SheetRow, column: Column, message: string) =>
    blame(row, columnTitle(column), message);
  const start = rows[0]!;

  // Which product is this? One of the SKUs may already belong to it.
  const skus = rows.map((row) => {
    const sku = Sku.safeParse(row.cells['sku'] ?? '');
    if (!sku.success) blameColumn(row, 'sku', row.cells['sku'] ? t('input.sku') : t('input.needed'));
    return sku.data ?? '';
  });
  const held = skus.map((sku) => known.skus.find((item) => item.sku === sku));
  const productId = held.find((item) => item)?.productId;
  held.forEach((item, index) => {
    if (item && item.productId !== productId) blameColumn(rows[index]!, 'sku', t('import.otherProduct'));
  });
  // The other cells of such a row are about a different product, so nothing more is said of them.
  if (held.some((item) => item && item.productId !== productId)) return { product: null, problems };
  const existing = known.products.find((product) => product.id === productId) ?? null;

  /** A cell that describes the product, so every row of it must agree. */
  const shared = (key: string, title: string) => {
    const filled = rows.filter((row) => row.cells[key]);
    const first = filled[0];
    for (const row of filled) {
      if (row.cells[key] !== first!.cells[key]) blame(row, title, t('import.differs', { row: first!.row }));
    }
    return first?.cells[key];
  };
  const about = (column: Column) => shared(column, columnTitle(column));

  const departmentName = about('department');
  const named = known.departments.find((department) =>
    [department.name, department.nameHi, department.slug].some(
      (name) => name && departmentName && plain(name) === plain(departmentName),
    ),
  );
  if (departmentName && !named)
    blameColumn(start, 'department', t('import.noDepartment', { name: departmentName }));
  if (!departmentName && !existing) blameColumn(start, 'department', t('input.needed'));
  const department =
    named ?? known.departments.find((item) => !departmentName && item.id === existing?.departmentId);

  const statusText = about('status');
  const status = (Object.keys(statuses) as (keyof typeof statuses)[]).find(
    (key) => statusText && plain(t(statuses[key] as TextKey)) === plain(statusText),
  );
  if (statusText && !status) blameColumn(start, 'status', t('import.status'));
  const returnableText = about('returnable');
  const returnable = yesOrNo(returnableText);
  if (returnableText && returnable === null) blameColumn(start, 'returnable', t('import.yesNo'));

  const attributes: Record<string, unknown> = { ...existing?.attributes };
  const detailTitles = new Map<string, string>();
  for (const key of new Set(rows.flatMap((row) => Object.keys(row.cells)))) {
    if (!key.startsWith('detail:')) continue;
    const detail = department?.details.find((item) => `detail:${plain(item.label)}` === key);
    const title = t('import.detail', { name: detail?.label ?? key.slice('detail:'.length) });
    const text = shared(key, title);
    if (!text || !department) continue;
    if (!detail) {
      blame(start, title, t('import.noDetail', { department: department.name }));
      continue;
    }
    detailTitles.set(`attributes.${detail.key}`, title);
    attributes[detail.key] =
      detail.type === 'number'
        ? orText(readNumber(text), text)
        : detail.type === 'yes_no'
          ? (yesOrNo(text) ?? text)
          : (detail.choices.find((choice) => plain(choice) === plain(text)) ?? text);
  }

  const versions: Draft['versions'] = (existing?.versions ?? []).map((version) => ({
    ...version,
    options: { ...version.options },
    was: version.sku,
    onHandBefore: version.onHand,
  }));
  rows.forEach((row, index) => {
    const sku = skus[index]!;
    let version = versions.find((item) => item.sku === sku);
    if (!version) {
      // A removed version that comes back still has its old stock.
      const onHand = held[index]?.onHand ?? 0;
      version = {
        sku,
        was: held[index] ? sku : null,
        options: {},
        pricePaise: Number.NaN,
        onHand,
        onHandBefore: onHand,
      };
      if (!row.cells['price']) blameColumn(row, 'price', t('input.needed'));
      versions.push(version);
    }
    const { price, mrp, stock, weight } = row.cells;
    for (const name of optionNames) if (row.cells[name]) version.options[name] = row.cells[name];
    if (price) version['pricePaise'] = readRupees(price) ?? Number.NaN;
    if (mrp) version['mrpPaise'] = readRupees(mrp) ?? Number.NaN;
    if (stock) version['onHand'] = readNumber(stock);
    if (weight) version['weightGrams'] = readNumber(weight);
    const reserved = held[index]?.reserved ?? 0;
    if (Number(version['onHand']) < reserved) blameColumn(row, 'stock', t('input.belowReserved'));
  });

  const draft: Draft = {
    name: about('name') ?? existing?.name ?? '',
    nameHi: about('nameHi') ?? existing?.nameHi ?? null,
    departmentId: department?.id ?? existing?.departmentId ?? '',
    description: about('description') ?? existing?.description ?? '',
    descriptionHi: about('descriptionHi') ?? existing?.descriptionHi ?? null,
    countryOfOrigin: about('country') ?? existing?.countryOfOrigin ?? '',
    hsnCode: about('hsn') ?? existing?.hsnCode ?? null,
    isReturnable: returnable ?? existing?.isReturnable ?? true,
    status: status ?? existing?.status ?? 'draft',
    attributes,
    versions,
    pictures: existing?.pictures ?? [],
  };
  const parsed = ProductInput.safeParse(draft);
  for (const issue of parsed.error?.issues ?? []) {
    const [part, place, field, option] = issue.path as [string, number?, string?, string?];
    if (part === 'versions' && place !== undefined) {
      const sku = versions[place]!.sku;
      const row = rows[skus.indexOf(sku)] ?? start;
      const column = field === 'options' ? ((option as OptionName) ?? null) : columnOf[field!];
      blame(row, column ? columnTitle(column) : t('import.options'), issue.message);
    } else blameColumn(start, columnOf[part] ?? 'name', issue.message);
  }
  if (!parsed.success) return { product: null, problems };

  if (department) {
    const checked = checkDetails(parsed.data.attributes, department.details);
    for (const [field, message] of Object.entries(checked.problems)) {
      blame(start, detailTitles.get(field) ?? columnTitle('department'), message);
    }
    parsed.data.attributes = checked.kept;
  }
  return { product: { existing, input: parsed.data, skus }, problems };
}

/** Where a problem found by the product rules belongs in the sheet. */
const columnOf: Record<string, Column> = {
  name: 'name',
  nameHi: 'nameHi',
  departmentId: 'department',
  description: 'description',
  descriptionHi: 'descriptionHi',
  countryOfOrigin: 'country',
  hsnCode: 'hsn',
  pictures: 'status',
  sku: 'sku',
  pricePaise: 'price',
  mrpPaise: 'mrp',
  weightGrams: 'weight',
  onHand: 'stock',
};

/** "12", "12.0" or "1,200". Anything else is not a number. */
const readNumber = (text: string) =>
  /^\d[\d,]*(\.\d+)?$/.test(text) ? Number(text.replaceAll(',', '')) : Number.NaN;

/** What cannot be read as a number stays as it is, so the check of the details can refuse it. */
const orText = (number: number, text: string) => (Number.isNaN(number) ? text : number);

function yesOrNo(text: string | undefined): boolean | null {
  if (!text) return null;
  if (/^(yes|y|true|1)$/i.test(text)) return true;
  return /^(no|n|false|0)$/i.test(text) ? false : null;
}

/** A file to start from: every column, and two versions of one product as an example. */
export function sampleSheet(departments: EditorDepartment[]): string[][] {
  const details = [...new Set(departments.flatMap(({ details }) => details.map(({ label }) => label)))];
  const example: Partial<Record<Column, string>> = {
    name: t('import.example.name'),
    department: departments[0]?.name ?? '',
    price: '1299',
    mrp: '1599',
    description: t('import.example.description'),
    country: 'India',
    returnable: t('editor.yes'),
    status: t('admin.status.draft'),
  };
  const row = (extra: Partial<Record<Column, string>>) => [
    ...columns.map((column) => ({ ...example, ...extra })[column] ?? ''),
    ...details.map(() => ''),
  ];
  return [
    [...columns.map(columnTitle), ...details.map((name) => t('import.detail', { name }))],
    row({ sku: 'EXAMPLE-RED', stock: '10', colour: t('import.example.red') }),
    row({ sku: 'EXAMPLE-BLUE', stock: '6', colour: t('import.example.blue') }),
  ];
}
