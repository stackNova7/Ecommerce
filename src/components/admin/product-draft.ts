import type { EditorDepartment, EditorProduct } from '../../db/queries/products.ts';
import { readRupees } from '../../domain/money.ts';
import { optionNames, optionText, type OptionName, type Options } from '../../domain/options.ts';
import type { ProductInput } from '../../domain/product-input.ts';

// What the form holds while someone types. Numbers stay text until saving, so "12." is not lost.

export type DraftVersion = {
  key: string;
  was: string | null;
  sku: string;
  options: Options;
  /** Empty until the owner chooses one. Shoppers then see the word instead of a coloured dot. */
  swatch: string;
  price: string;
  mrp: string;
  weight: string;
  onHand: string;
  onHandBefore: number;
};
/** `version` is the key of the one version the photo shows, or empty for all of them. */
export type DraftPicture = { key: string; source: string; alt: string; version: string };

export type Draft = {
  name: string;
  nameHi: string;
  departmentId: string;
  description: string;
  descriptionHi: string;
  countryOfOrigin: string;
  hsnCode: string;
  isReturnable: boolean;
  status: ProductInput['status'];
  /** The ways versions differ, at most two. */
  differ: OptionName[];
  attributes: Record<string, string>;
  versions: DraftVersion[];
  pictures: DraftPicture[];
};

let made = 0;
export const newKey = () => `new-${++made}`;

export const emptyVersion = (like?: DraftVersion): DraftVersion => ({
  key: newKey(),
  was: null,
  sku: '',
  options: {},
  swatch: '',
  price: like?.price ?? '',
  mrp: like?.mrp ?? '',
  weight: like?.weight ?? '',
  onHand: '',
  onHandBefore: 0,
});

export const emptyDraft = (): Draft => ({
  name: '',
  nameHi: '',
  departmentId: '',
  description: '',
  descriptionHi: '',
  countryOfOrigin: 'India',
  hsnCode: '',
  isReturnable: true,
  status: 'draft',
  differ: [],
  attributes: {},
  versions: [emptyVersion()],
  pictures: [],
});

const rupees = (paise: number | null) => (paise === null ? '' : String(paise / 100));

export function toDraft(product: EditorProduct): Draft {
  const versions = product.versions.map((version) => ({
    key: version.sku,
    was: version.sku,
    sku: version.sku,
    options: version.options,
    swatch: version.swatch ?? '',
    price: rupees(version.pricePaise),
    mrp: rupees(version.mrpPaise),
    weight: version.weightGrams === null ? '' : String(version.weightGrams),
    onHand: String(version.onHand),
    onHandBefore: version.onHand,
  }));
  return {
    name: product.name,
    nameHi: product.nameHi ?? '',
    departmentId: product.departmentId,
    description: product.description,
    descriptionHi: product.descriptionHi ?? '',
    countryOfOrigin: product.countryOfOrigin,
    hsnCode: product.hsnCode ?? '',
    isReturnable: product.isReturnable,
    status: product.status,
    differ: optionNames.filter((name) => versions.some((version) => version.options[name])),
    attributes: Object.fromEntries(
      Object.entries(product.attributes).map(([key, value]) => [key, String(value)]),
    ),
    versions: versions.length ? versions : [emptyVersion()],
    pictures: product.pictures.map((picture, index) => ({
      key: `${index}-${picture.source}`,
      source: picture.source,
      alt: picture.alt,
      version: picture.sku ?? '',
    })),
  };
}

const part = (text: string) =>
  text
    .normalize('NFKD')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 3);

/** "Steel bottle" in Blue → "STE-BOT-BLU". Used when the owner leaves the SKU empty. */
export function suggestSku(draft: Draft, version: DraftVersion): string {
  const words = draft.name.split(/[^\p{L}\p{N}]+/u).map(part);
  const choices = draft.differ.map((name) => part(version.options[name] ?? ''));
  const base = [...words.filter(Boolean).slice(0, 2), ...choices.filter(Boolean)].join('-') || 'ITEM';
  const others = draft.versions.filter((other) => other !== version);
  const before = draft.versions.slice(0, draft.versions.indexOf(version));
  const taken = new Set(others.map((other) => other.sku.toUpperCase()).filter(Boolean));
  for (const other of before) if (!other.sku) taken.add(suggestSku({ ...draft, versions: before }, other));
  let sku = base;
  for (let n = 2; taken.has(sku); n++) sku = `${base}-${n}`;
  return sku;
}

const number = (text: string) => (text.trim() ? Number(text) : Number.NaN);

/** Turns the form into what the server expects. Its rules then say what is missing or wrong. */
export function toInput(draft: Draft, department: EditorDepartment | undefined) {
  const skuOf = new Map(
    draft.versions.map((version) => [version.key, version.sku.trim() || suggestSku(draft, version)]),
  );
  const chosen = (version: DraftVersion) =>
    Object.fromEntries(
      draft.differ.map((name) => [name, version.options[name]?.trim() ?? '']).filter(([, value]) => value),
    ) as Options;
  return {
    name: draft.name,
    nameHi: draft.nameHi || null,
    departmentId: draft.departmentId,
    description: draft.description,
    descriptionHi: draft.descriptionHi || null,
    countryOfOrigin: draft.countryOfOrigin,
    hsnCode: draft.hsnCode.trim() || null,
    isReturnable: draft.isReturnable,
    status: draft.status,
    attributes: Object.fromEntries(
      (department?.details ?? []).flatMap(({ key, type }): [string, string | number | boolean][] => {
        const text = draft.attributes[key]?.trim();
        if (!text) return [];
        // A number that cannot be read is sent as it is, so the server can point at the field.
        if (type === 'number') return [[key, Number.isFinite(Number(text)) ? Number(text) : text]];
        return [[key, type === 'yes_no' ? text === 'true' : text]];
      }),
    ),
    versions: draft.versions.map((version) => ({
      sku: skuOf.get(version.key)!,
      was: version.was,
      suggested: !version.sku.trim(),
      options: chosen(version),
      swatch: draft.differ.includes('colour') ? version.swatch || null : null,
      pricePaise: readRupees(version.price) ?? Number.NaN,
      mrpPaise: version.mrp.trim() ? (readRupees(version.mrp) ?? Number.NaN) : null,
      weightGrams: version.weight.trim() ? number(version.weight) : null,
      onHand: version.onHand.trim() ? number(version.onHand) : 0,
      onHandBefore: version.onHandBefore,
    })),
    pictures: draft.pictures.map((picture) => {
      const version = draft.versions.find((item) => item.key === picture.version);
      const words = version ? optionText(chosen(version)) : '';
      return {
        source: picture.source,
        alt: picture.alt.trim() || [draft.name.trim(), words].filter(Boolean).join(', '),
        sku: version ? skuOf.get(version.key)! : null,
      };
    }),
  };
}
